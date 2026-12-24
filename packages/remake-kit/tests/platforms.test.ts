import { mkdirSync, mkdtempSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main, type Io } from '../src/main';
import { fetchMetrics, readMetrics } from '../src/metrics';
import { buildReport } from '../src/report';
import { addToQueue, aiPending, confirmAiLabel, connectorChooser, instagramConnector, readQueue, runQueue, writeQueue, youtubeConnector, type QueueItem } from '../src/publish';
import { shortResource, youtubeId, type YouTubeClient } from '../src/youtube';
import { CONTAINER, MEDIA, startMetaMock, type MetaMock } from './meta-mock';
import { after, postedWork } from './posted';
import { startYtMock, VIDEO_ID, type YtMock } from './youtube-mock';

const CAPTION = 'Hỏi AI đúng cách <ngay>\n\nCông thức 4 phần.\n\n#ai #chatgpt #promptengineering';
const SIZE = 1_234_567;

/** A work directory with one export folder of `platform`, as rk export writes it. */
const exported = (platform: 'reels' | 'shorts' | 'tiktok', ai = true) => {
  const work = mkdtempSync(join(tmpdir(), `rk-${platform}-`));
  const folder = join(work, 'export', platform);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `final-${platform}.mp4`), Buffer.alloc(SIZE, 3));
  writeFileSync(join(folder, 'post.md'), '- Tiêu đề / dòng đầu: Hỏi AI đúng cách\n- Mô tả: Công thức 4 phần.\n- Hashtag: ai, chatgpt\n');
  writeFileSync(join(folder, 'checks.json'), JSON.stringify({ platform, checks: ai ? [{ level: 'warning', id: 'ai-label', message: 'clip AI' }] : [] }));
  return { work, folder, video: join(folder, `final-${platform}.mp4`) };
};

const item = (folder: string, extra: Partial<QueueItem> = {}): QueueItem => ({ id: 'p1', folder, platform: 'reels', at: new Date(0).toISOString(), mode: 'direct', title: CAPTION, isAigc: true, state: 'queued', attempts: 0, history: [], ...extra });

describe('the queue per platform', () => {
  it('Reels take no privacy level; a Short posted directly needs one of public, unlisted, private', () => {
    const r = exported('reels');
    expect(addToQueue({ work: r.work, folder: r.folder, mode: 'direct', privacy: 'PUBLIC' }).problems[0]).toContain('Reels không có lựa chọn quyền riêng tư');
    expect(addToQueue({ work: r.work, folder: r.folder, mode: 'direct' }).ok).toBe(true);
    const s = exported('shorts');
    expect(addToQueue({ work: s.work, folder: s.folder, mode: 'direct' }).problems[0]).toContain('public|unlisted|private');
    expect(addToQueue({ work: s.work, folder: s.folder, mode: 'direct', privacy: 'unlisted' }).ok).toBe(true);
    expect(addToQueue({ work: s.work, folder: s.folder }).item?.mode).toBe('draft');
  });

  it('live: a Reel draft stays in the outbox (the API has no drafts), and nothing needs an Instagram token for it', async () => {
    const { work, folder } = exported('reels');
    addToQueue({ work, folder, now: new Date(0) });
    const r = await runQueue(work, connectorChooser(work, true, { RK_IG_TOKEN_FILE: join(work, 'none.json') }), new Date(1));
    expect(r.ran[0]).toMatchObject({ connector: 'outbox', state: 'posted' });
    const request = JSON.parse(readFileSync(join(work, 'publish', 'outbox', readQueue(work)[0]?.id as string, 'request.json'), 'utf8')) as { note: string };
    expect(request.note).toContain('Instagram không có bản nháp qua API');
    // posted by hand: the AI label is a reminder until the creator confirms it
    expect(readQueue(work)[0]?.aiLabel).toBe('manual');
    expect(aiPending(readQueue(work)).map((i) => i.id)).toEqual([readQueue(work)[0]?.id]);
  });

  it('the outbox shows the Short exactly as it would be sent: private draft, AI flag, tags from the hashtags', async () => {
    const { work, folder } = exported('shorts');
    addToQueue({ work, folder, now: new Date(0) });
    await runQueue(work, connectorChooser(work, false, {}), new Date(1));
    const request = JSON.parse(readFileSync(join(work, 'publish', 'outbox', readQueue(work)[0]?.id as string, 'request.json'), 'utf8')) as { body: { status: Record<string, unknown>; snippet: Record<string, unknown> } };
    expect(request.body.status).toEqual({ privacyStatus: 'private', selfDeclaredMadeForKids: false, containsSyntheticMedia: true });
    expect(request.body.snippet).toMatchObject({ title: 'Hỏi AI đúng cách', tags: ['ai', 'chatgpt'] });
  });

  it('a reminder is confirmed once, only for a post with AI clips and no label through the API', async () => {
    const { work, folder } = exported('tiktok');
    addToQueue({ work, folder, now: new Date(0) });
    await runQueue(work, connectorChooser(work, false, {}), new Date(1));
    const id = readQueue(work)[0]?.id as string;
    expect(confirmAiLabel(work, 'nope').ok).toBe(false);
    expect(confirmAiLabel(work, id, new Date(5))).toEqual({ ok: true, problems: [] });
    expect(readQueue(work)[0]).toMatchObject({ aiLabel: 'manual', aiConfirmedAt: new Date(5).toISOString() });
    expect(aiPending(readQueue(work))).toEqual([]);
    writeQueue(work, readQueue(work).map((x) => ({ ...x, aiLabel: 'api' as const, aiConfirmedAt: undefined })));
    expect(confirmAiLabel(work, id).problems[0]).toContain('qua API');
  });
});

describe('Instagram Reels against a stand-in of the documented API', () => {
  let mock: MetaMock | undefined;
  afterEach(async () => {
    await mock?.close();
    mock = undefined;
  });
  const client = (m: MetaMock) => ({ base: m.base, upload: m.base, version: 'v27.0', token: 'good-token', userId: 'ig-1' });

  it('makes a resumable container with the AI label, uploads with OAuth, publishes once it is FINISHED, keeps the container first', async () => {
    mock = await startMetaMock();
    const { folder, video } = exported('reels');
    const it1 = item(folder);
    let saved: string | undefined;
    const out = await instagramConnector(client(mock)).send(it1, video, () => (saved = it1.publishId));
    expect(out).toEqual({ state: 'posted', publishId: CONTAINER, postIds: [MEDIA], url: 'https://www.instagram.com/reel/ABC123xyz/', aiLabel: 'api' });
    expect(saved).toBe(CONTAINER);
    const create = mock.requests.find((r) => r.path === '/v27.0/ig-1/media');
    expect(JSON.parse(create?.body.toString() ?? '{}')).toEqual({ media_type: 'REELS', upload_type: 'resumable', caption: CAPTION, is_ai_generated: true });
    const upload = mock.requests.find((r) => r.path.startsWith('/ig-api-upload/'));
    expect(upload?.headers).toMatchObject({ authorization: 'OAuth good-token', offset: '0', file_size: String(SIZE) });
    expect(mock.received()).toBe(SIZE);
    expect(mock.requests.find((r) => r.path === '/v27.0/ig-1/content_publishing_limit')?.url).toContain('fields=quota_usage,config');
    expect(mock.published()).toBe(1);
  });

  it('while Instagram processes, the post waits; the next run publishes it once, and a container already published is never published again', async () => {
    mock = await startMetaMock({ statuses: ['IN_PROGRESS', 'FINISHED', 'PUBLISHED'] });
    const { folder, video } = exported('reels');
    const it1 = item(folder);
    const c = instagramConnector(client(mock));
    expect(await c.send(it1, video, () => undefined)).toMatchObject({ state: 'sent', publishId: CONTAINER });
    expect(await c.send(it1, video, () => undefined)).toMatchObject({ state: 'posted', postIds: [MEDIA] });
    const again = await c.send(it1, video, () => undefined);
    expect(again).toMatchObject({ state: 'posted' });
    expect(again.note).toContain('đã được đăng từ trước');
    expect(mock.published()).toBe(1);
    expect(mock.requests.filter((r) => r.path === '/v27.0/ig-1/media').length).toBe(1);
  });

  it('when the API refuses is_ai_generated, makes the container without it and the label becomes a reminder', async () => {
    mock = await startMetaMock({ rejectAiLabel: true });
    const { folder, video } = exported('reels');
    const it1 = item(folder);
    expect(await instagramConnector(client(mock)).send(it1, video, () => undefined)).toMatchObject({ state: 'posted', aiLabel: 'manual' });
    expect(mock.requests.filter((r) => r.path === '/v27.0/ig-1/media').map((r) => 'is_ai_generated' in JSON.parse(r.body.toString()))).toEqual([true, false]);
  });

  it('an upload cut short is resumed from bytes_transferred on the next run', async () => {
    mock = await startMetaMock({ dropAfter: 500_000, statuses: ['IN_PROGRESS', 'FINISHED'] });
    const { folder, video } = exported('reels');
    const it1 = item(folder);
    const first = await instagramConnector(client(mock)).send(it1, video, () => undefined);
    expect(first).toMatchObject({ state: 'sent', publishId: CONTAINER, retryable: true });
    const second = await instagramConnector(client(mock)).send(it1, video, () => undefined);
    expect(second).toMatchObject({ state: 'posted', postIds: [MEDIA] });
    const uploads = mock.requests.filter((r) => r.path.startsWith('/ig-api-upload/'));
    expect(uploads.map((r) => r.headers.offset)).toEqual(['0', '500000']);
    expect(mock.received()).toBe(SIZE);
  });

  it('refuses before uploading: the daily limit reached (retry later), a file over 300 MB; reports an expired container', async () => {
    mock = await startMetaMock({ quota: { used: 50, total: 50 } });
    const { folder, video } = exported('reels');
    expect(await instagramConnector(client(mock)).send(item(folder), video, () => undefined)).toMatchObject({ state: 'failed', retryable: true });
    expect(mock.requests.some((r) => r.path === '/v27.0/ig-1/media')).toBe(false);
    const big = join(folder, 'big.mp4');
    writeFileSync(big, '');
    truncateSync(big, 301 * 1024 * 1024); // sparse: nothing is read before the size check
    expect((await instagramConnector(client(mock)).send(item(folder), big, () => undefined)).error).toContain('300 MB');
    await mock.close();
    mock = await startMetaMock({ statuses: ['EXPIRED'] });
    expect(await instagramConnector(client(mock)).send(item(folder, { publishId: CONTAINER }), video, () => undefined)).toMatchObject({ state: 'failed', retryable: false });
  });
});

describe('YouTube Shorts against a stand-in of the documented resumable upload', () => {
  let mock: YtMock | undefined;
  afterEach(async () => {
    await mock?.close();
    mock = undefined;
  });
  const client = (m: YtMock, extra: Partial<YouTubeClient> = {}): YouTubeClient => ({ upload: `${m.base}/upload/youtube/v3/videos`, api: `${m.base}/youtube/v3`, tokenUrl: `${m.base}/token`, token: { accessToken: 'yt-good' }, backoffMs: 0, ...extra });

  it('the video resource: title of 100 characters without < >, description, tags within 500 characters, the AI flag', () => {
    const r = shortResource({ caption: `${'a'.repeat(120)}\n\nmô tả <b>\n\n#${'x'.repeat(300)} #${'y'.repeat(300)} #ai #a`, privacy: 'unlisted', isAigc: false }) as { snippet: Record<string, unknown>; status: Record<string, unknown> };
    expect((r.snippet.title as string).length).toBe(100);
    expect(r.snippet.description).not.toMatch(/[<>]/);
    expect(r.snippet.tags).toEqual(['x'.repeat(300), 'ai']);
    expect(r.status).toEqual({ privacyStatus: 'unlisted', selfDeclaredMadeForKids: false, containsSyntheticMedia: false });
    expect(youtubeId('https://youtube.com/shorts/abcDEF12345?feature=share')).toBe('abcDEF12345');
    expect(youtubeId('https://www.youtube.com/watch?v=abcDEF12345&t=1')).toBe('abcDEF12345');
    expect(youtubeId('https://youtu.be/abcDEF12345')).toBe('abcDEF12345');
    expect(youtubeId('https://youtube.com/@kenh')).toBeUndefined();
  });

  it('a draft uploads as private with containsSyntheticMedia, in one PUT; the session is kept before the upload', async () => {
    mock = await startYtMock();
    const { folder, video } = exported('shorts');
    const it1 = item(folder, { platform: 'shorts', mode: 'draft' });
    let saved: string | undefined;
    const out = await youtubeConnector(client(mock)).send(it1, video, () => (saved = it1.uploadSession));
    expect(out).toMatchObject({ state: 'posted', postIds: [VIDEO_ID], url: `https://youtube.com/shorts/${VIDEO_ID}`, aiLabel: 'api' });
    expect(out.note).toContain('private');
    expect(saved).toMatch(/upload_id=s1$/);
    expect(it1.uploadSession).toBeUndefined();
    const start = mock.requests.find((r) => r.method === 'POST');
    expect(start?.url).toBe('/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status');
    expect(start?.headers).toMatchObject({ 'x-upload-content-length': String(SIZE), 'x-upload-content-type': 'video/mp4', 'content-type': 'application/json; charset=UTF-8' });
    expect(mock.resource()).toEqual({ snippet: { title: 'Hỏi AI đúng cách ngay', description: 'Công thức 4 phần.\n\n#ai #chatgpt #promptengineering', tags: ['ai', 'chatgpt', 'promptengineering'], categoryId: '22' }, status: { privacyStatus: 'private', selfDeclaredMadeForKids: false, containsSyntheticMedia: true } });
    expect(mock.requests.filter((r) => r.method === 'PUT').length).toBe(1);
  });

  it('after a 503 part way, asks where the upload stands (308 + Range) and sends only the rest', async () => {
    mock = await startYtMock({ dropAfter: 400_000 });
    const { folder, video } = exported('shorts');
    const out = await youtubeConnector(client(mock)).send(item(folder, { platform: 'shorts', mode: 'direct', privacy: 'public' }), video, () => undefined);
    expect(out).toMatchObject({ state: 'posted', postIds: [VIDEO_ID] });
    const puts = mock.requests.filter((r) => r.method === 'PUT').map((r) => r.headers['content-range'] ?? 'whole');
    expect(puts).toEqual(['whole', `bytes */${SIZE}`, `bytes 400000-${SIZE - 1}/${SIZE}`]);
    expect(mock.received()).toBe(SIZE);
    expect((mock.resource()?.status as Record<string, unknown>).privacyStatus).toBe('public');
  });

  it('a session that already finished gives its video back without sending the file again; an expired one starts over', async () => {
    mock = await startYtMock();
    const { folder, video } = exported('shorts');
    const it1 = item(folder, { platform: 'shorts', mode: 'draft' });
    const c = youtubeConnector(client(mock));
    // a run that stopped right after the upload: the session is on disk, the id is not
    const session = await (await import('../src/youtube')).startUpload(client(mock), shortResource({ caption: CAPTION, privacy: 'private', isAigc: true }), SIZE);
    await (await import('../src/youtube')).sendVideo(client(mock), session, video);
    it1.uploadSession = session;
    expect(await c.send(it1, video, () => undefined)).toMatchObject({ state: 'posted', postIds: [VIDEO_ID] });
    expect(mock.requests.filter((r) => r.method === 'PUT' && r.body.length > 0).length).toBe(1);
    // an expired session (404 on the status check): a new session, the whole file again
    const it2 = item(folder, { platform: 'shorts', mode: 'draft', uploadSession: `${mock.base}/upload/youtube/v3/videos?uploadType=resumable&upload_id=gone` });
    expect(await c.send(it2, video, () => undefined)).toMatchObject({ state: 'posted' });
    expect(mock.sessions()).toBe(2);
  });

  it('refreshes an expired token once and keeps the refresh token; a quota refusal is retried later', async () => {
    mock = await startYtMock({ tokens: ['other'] });
    const { folder, video } = exported('shorts');
    const tokens: string[] = [];
    const out = await youtubeConnector(client(mock, { token: { accessToken: 'old', refreshToken: 'yt-refresh' }, clientId: 'cid', clientSecret: 'secret', onToken: (t) => tokens.push(`${t.accessToken}/${t.refreshToken}`) })).send(item(folder, { platform: 'shorts', mode: 'draft' }), video, () => undefined);
    expect(out.state).toBe('posted');
    expect(tokens).toEqual(['yt-fresh/yt-refresh']);
    expect(Object.fromEntries(new URLSearchParams(mock.requests.find((r) => r.path === '/token')?.body.toString()))).toEqual({ client_id: 'cid', client_secret: 'secret', grant_type: 'refresh_token', refresh_token: 'yt-refresh' });
    await mock.close();
    mock = await startYtMock({ initError: { reason: 'quotaExceeded', http: 403 } });
    expect(await youtubeConnector(client(mock)).send(item(folder, { platform: 'shorts', mode: 'draft' }), video, () => undefined)).toMatchObject({ state: 'failed', retryable: true });
  });
});

describe('rk metrics fetch for Reels and Shorts', () => {
  let meta: MetaMock | undefined;
  let yt: YtMock | undefined;
  afterEach(async () => {
    await meta?.close();
    await yt?.close();
    meta = yt = undefined;
  });

  it('reads a Reel rk published (insights, followers_count) and a Short (string counts, subscribers); a Reel posted by hand stays manual', async () => {
    meta = await startMetaMock({ insights: { views: 3400, likes: 210, comments: 12, shares: 30, saved: 44 }, followers: 2500 });
    yt = await startYtMock({ stats: { [VIDEO_ID]: { viewCount: '8100', likeCount: '400', commentCount: '21', publishedAt: '2026-12-18T02:00:00Z' } }, subscribers: '1230' });
    const { work } = postedWork([
      { id: 'reels-1', platform: 'reels', postIds: [MEDIA], publishId: CONTAINER },
      { id: 'reels-2', platform: 'reels', connector: 'outbox', publishId: 'outbox-reels-2' },
      { id: 'shorts-1', platform: 'shorts', postIds: [VIDEO_ID] },
    ]);
    const dry = await fetchMetrics(work, undefined);
    expect(dry.requests.map((q) => q.endpoint)).toEqual([`/{version}/${MEDIA}/insights?metric=views,likes,comments,shares,saved`, '/{version}/{ig-user-id}?fields=followers_count', `videos?part=statistics,snippet&id=${VIDEO_ID}`, 'channels?part=statistics&mine=true']);
    expect(dry.manual).toEqual(['reels-2']);
    const r = await fetchMetrics(work, { meta: { base: meta.base, upload: meta.base, version: 'v27.0', token: 'good-token', userId: 'ig-1' }, youtube: { upload: '', api: `${yt.base}/youtube/v3`, tokenUrl: '', token: { accessToken: 'yt-good' } } }, new Date(after(2)));
    expect(r.read).toEqual([{ id: 'reels-1', views: 3400 }, { id: 'shorts-1', views: 8100 }]);
    const store = readMetrics(work);
    expect(store.posts['reels-1']?.snapshots[0]).toEqual({ at: after(2), views: 3400, likes: 210, comments: 12, shares: 30, saved: 44, followers: 2500, source: 'instagram' });
    expect(store.posts['shorts-1']).toEqual({ postedAt: '2026-12-18T02:00:00.000Z', snapshots: [{ at: after(2), views: 8100, likes: 400, comments: 21, followers: 1230, source: 'youtube' }] });
  });
});

describe('the commands', () => {
  it('rk publish list marks a label waiting for confirmation, rk publish confirm records it, the report notes it', async () => {
    const { work, folder } = exported('tiktok');
    addToQueue({ work, folder, now: new Date(0) });
    await runQueue(work, connectorChooser(work, false, {}), new Date(1));
    const id = readQueue(work)[0]?.id as string;
    const out: string[] = [];
    const io: Io = { out: (s) => out.push(s), err: (s) => out.push(s), env: {}, run: () => Promise.reject(new Error('no popost')), nodeVersion: 'v22.22.2' };
    expect(await main(['publish', 'list', '--dir', work], io)).toBe(0);
    expect(out.join('')).toMatch(new RegExp(`${id} .*nhãn AI: CHỜ XÁC NHẬN[\\s\\S]*rk publish confirm <bài> --ai-label`));
    expect(buildReport(work).notes.join('\n')).toContain(`chưa xác nhận nhãn: ${id}`);
    expect(await main(['publish', 'confirm', id, '--dir', work], io)).toBe(2);
    expect(await main(['publish', 'confirm', id, '--ai-label', '--dir', work], io)).toBe(0);
    out.length = 0;
    await main(['publish', 'list', '--dir', work], io);
    expect(out.join('')).toContain('nhãn AI: đã xác nhận');
  });
});
