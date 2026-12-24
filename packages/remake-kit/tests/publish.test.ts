import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addToQueue, captionOf, connectorChooser, parsePost, readQueue, runQueue, tiktokConnector, writeQueue, type QueueItem } from '../src/publish';
import { creatorInfo, directBody, planChunks, uploadChunks } from '../src/tiktok';
import { startMock, type Mock } from './tiktok-mock';

describe('chunks', () => {
  it('sends a file up to 64 MB whole, and splits a larger one with the rest on the last chunk (the documented example)', () => {
    expect(planChunks(3_000_000)).toEqual({ chunkSize: 3_000_000, count: 1, ranges: [[0, 2_999_999]] });
    const big = planChunks(70_000_123);
    expect(big.chunkSize).toBe(10_000_000);
    expect(big.count).toBe(7);
    expect(big.ranges.at(-1)).toEqual([60_000_000, 70_000_122]);
    expect(() => planChunks(0)).toThrow();
  });

  it('builds the direct post body with the required brand toggles and the AI label', () => {
    const b = directBody({ title: 'x', privacy: 'SELF_ONLY', isAigc: true, coverMs: 1000.4 }, 3_000_000, planChunks(3_000_000));
    expect(b).toEqual({
      post_info: { title: 'x', privacy_level: 'SELF_ONLY', disable_duet: false, disable_comment: false, disable_stitch: false, video_cover_timestamp_ms: 1000, brand_content_toggle: false, brand_organic_toggle: false, is_aigc: true },
      source_info: { source: 'FILE_UPLOAD', video_size: 3_000_000, chunk_size: 3_000_000, total_chunk_count: 1 },
    });
  });
});

describe('big integers', () => {
  it('keeps int64 post ids exact', async () => {
    const { parseBigJson } = await import('../src/tiktok');
    expect(parseBigJson('{"data":{"publicaly_available_post_id":[7300000000000000001, 7300000000000000002],"uploaded_bytes":1234}}')).toEqual({ data: { publicaly_available_post_id: ['7300000000000000001', '7300000000000000002'], uploaded_bytes: 1234 } });
    expect(parseBigJson('{"id":"7300000000000000001","n":12}')).toEqual({ id: '7300000000000000001', n: 12 });
  });
});

describe('post.md', () => {
  it('reads the three fields rk export leaves to fill, and joins them into one caption', () => {
    const p = parsePost('# Đăng lên TikTok\n\n- Tiêu đề / dòng đầu: Bạn đang hỏi AI sai cách?\n- Mô tả: Công thức 4 phần.\n- Hashtag: ai, #chatgpt promptengineering\n');
    expect(p).toEqual({ title: 'Bạn đang hỏi AI sai cách?', description: 'Công thức 4 phần.', hashtags: 'ai, #chatgpt promptengineering' });
    expect(captionOf(p)).toBe('Bạn đang hỏi AI sai cách?\n\nCông thức 4 phần.\n\n#ai #chatgpt #promptengineering');
  });
});

/** A work directory with one export folder as rk export writes it. */
const exported = (opts: { todo?: boolean; error?: boolean; ai?: boolean } = {}) => {
  const work = mkdtempSync(join(tmpdir(), 'rk-publish-'));
  const folder = join(work, 'export', 'tiktok');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'final-tiktok.mp4'), Buffer.alloc(1_234_567, 7));
  writeFileSync(join(folder, 'post.md'), `- Tiêu đề / dòng đầu: ${opts.todo ? 'TODO' : 'Hỏi AI đúng cách'}\n- Mô tả: Công thức 4 phần.\n- Hashtag: ai\n`);
  const checks = [...(opts.error ? [{ level: 'error', id: 'length', message: 'quá dài' }] : []), ...(opts.ai ? [{ level: 'warning', id: 'ai-label', message: 'clip AI' }] : [])];
  writeFileSync(join(folder, 'checks.json'), JSON.stringify({ platform: 'tiktok', checks }));
  return { work, folder };
};

describe('the queue', () => {
  it('refuses an export with a TODO, an error, or a direct post without a privacy level', () => {
    const a = exported({ todo: true });
    expect(addToQueue({ work: a.work, folder: a.folder }).problems).toEqual(['post.md: điền Tiêu đề / dòng đầu']);
    const b = exported({ error: true });
    expect(addToQueue({ work: b.work, folder: b.folder }).problems).toEqual(['checks.json còn lỗi: quá dài']);
    const c = exported();
    expect(addToQueue({ work: c.work, folder: c.folder, mode: 'direct' }).problems[0]).toContain('--privacy');
  });

  it('sends only what is due, to the outbox unless --live, and never twice', async () => {
    const { work, folder } = exported({ ai: true });
    const now = new Date('2026-12-24T10:00:00Z');
    expect(addToQueue({ work, folder, at: '2026-12-24T09:00:00Z', now }).item).toMatchObject({ state: 'queued', isAigc: true, mode: 'draft' });
    expect(addToQueue({ work, folder, at: '2026-12-25T09:00:00Z', now }).ok).toBe(true);
    const r = await runQueue(work, connectorChooser(work, false, {}), now);
    expect(r).toEqual({ ran: [{ id: readQueue(work)[0]?.id, state: 'posted', error: undefined, connector: 'outbox' }], waiting: 1 });
    const outbox = join(work, 'publish', 'outbox', readQueue(work)[0]?.id as string);
    expect(readdirSync(outbox).sort()).toEqual(['final-tiktok.mp4', 'request.json']);
    expect(JSON.parse(readFileSync(join(outbox, 'request.json'), 'utf8'))).toMatchObject({ endpoint: '/v2/post/publish/inbox/video/init/', caption: 'Hỏi AI đúng cách\n\nCông thức 4 phần.\n\n#ai' });
    // a second run sends nothing more
    expect((await runQueue(work, connectorChooser(work, false, {}), now)).ran).toEqual([]);
  });
});

describe('the TikTok connector against a stand-in of the documented API', () => {
  let mock: Mock | undefined;
  afterEach(async () => {
    await mock?.close();
    mock = undefined;
  });

  const item = (folder: string, extra: Partial<QueueItem> = {}): QueueItem => ({ id: 't1', folder, platform: 'tiktok', at: new Date(0).toISOString(), mode: 'draft', title: 'Hỏi AI đúng cách', isAigc: true, state: 'queued', attempts: 0, history: [], ...extra });

  it('uploads to the inbox in one chunk and keeps the publish_id before uploading', async () => {
    mock = await startMock();
    const { folder } = exported();
    const it1 = item(folder);
    let savedId: string | undefined;
    const out = await tiktokConnector({ base: mock.base, token: { accessToken: 'good-token' } }).send(it1, join(folder, 'final-tiktok.mp4'), () => (savedId = it1.publishId));
    // a draft in the inbox cannot carry is_aigc: the label is the creator's to turn on in the app
    expect(out).toEqual({ state: 'inbox', publishId: 'v_pub_123', aiLabel: 'manual' });
    expect(savedId).toBe('v_pub_123');
    const init = mock.requests.find((r) => r.path === '/v2/post/publish/inbox/video/init/');
    expect(JSON.parse(init?.body.toString() ?? '{}')).toEqual({ source_info: { source: 'FILE_UPLOAD', video_size: 1_234_567, chunk_size: 1_234_567, total_chunk_count: 1 } });
    const put = mock.requests.find((r) => r.method === 'PUT');
    expect(put?.headers['content-range']).toBe('bytes 0-1234566/1234567');
    expect(put?.headers['content-type']).toBe('video/mp4');
    expect(mock.received()).toBe(1_234_567);
  });

  it('a direct post checks the privacy level against the creator, sends the AI label, and follows the status to PUBLISH_COMPLETE', async () => {
    mock = await startMock({ privacyOptions: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], statuses: [{ status: 'PROCESSING_UPLOAD' }, { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7300000000000000001'] }] });
    const { folder } = exported();
    const client = { base: mock.base, token: { accessToken: 'good-token' } };
    expect((await creatorInfo(client)).privacyOptions).toEqual(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']);
    const refused = await tiktokConnector(client).send(item(folder, { mode: 'direct', privacy: 'FOLLOWER_OF_CREATOR' }), join(folder, 'final-tiktok.mp4'), () => undefined);
    expect(refused).toMatchObject({ state: 'failed', retryable: false });
    const it2 = item(folder, { mode: 'direct', privacy: 'PUBLIC_TO_EVERYONE' });
    expect(await tiktokConnector(client).send(it2, join(folder, 'final-tiktok.mp4'), () => undefined)).toEqual({ state: 'sent', publishId: 'v_pub_123', aiLabel: 'api' });
    const init = JSON.parse(mock.requests.find((r) => r.path === '/v2/post/publish/video/init/')?.body.toString() ?? '{}') as { post_info: Record<string, unknown> };
    expect(init.post_info).toMatchObject({ privacy_level: 'PUBLIC_TO_EVERYONE', is_aigc: true, disable_duet: true, disable_stitch: true, brand_content_toggle: false });
    // the follow-up only asks for the status: no second init
    expect(await tiktokConnector(client).send(it2, join(folder, 'final-tiktok.mp4'), () => undefined)).toMatchObject({ state: 'posted', postIds: ['7300000000000000001'] });
    expect(mock.requests.filter((r) => r.path.endsWith('/init/')).length).toBe(1);
  });

  it('refreshes an expired token once, and keeps the new refresh token', async () => {
    mock = await startMock({ tokens: ['other'] });
    const { folder } = exported();
    const saved: string[] = [];
    const out = await tiktokConnector({ base: mock.base, token: { accessToken: 'expired', refreshToken: 'refresh-1' }, clientKey: 'k', clientSecret: 's', onToken: (t) => saved.push(`${t.accessToken}/${t.refreshToken}`) }).send(item(folder), join(folder, 'final-tiktok.mp4'), () => undefined);
    expect(out.state).toBe('inbox');
    expect(saved).toEqual(['fresh-token/refresh-2']);
    const form = new URLSearchParams(mock.requests.find((r) => r.path === '/v2/oauth/token/')?.body.toString());
    expect(Object.fromEntries(form)).toEqual({ client_key: 'k', client_secret: 's', grant_type: 'refresh_token', refresh_token: 'refresh-1' });
  });

  it('reports the documented refusals: an unaudited app posting publicly, a rate limit to retry', async () => {
    mock = await startMock({ privacyOptions: ['PUBLIC_TO_EVERYONE'], initError: { code: 'unaudited_client_can_only_post_to_private_accounts', http: 403 } });
    const { folder } = exported();
    const out = await tiktokConnector({ base: mock.base, token: { accessToken: 'good-token' } }).send(item(folder, { mode: 'direct', privacy: 'PUBLIC_TO_EVERYONE' }), join(folder, 'final-tiktok.mp4'), () => undefined);
    expect(out).toMatchObject({ state: 'failed', retryable: false });
    expect(out.error).toContain('unaudited_client_can_only_post_to_private_accounts');
    await mock.close();
    mock = await startMock({ initError: { code: 'rate_limit_exceeded', http: 429 } });
    expect(await tiktokConnector({ base: mock.base, token: { accessToken: 'good-token' } }).send(item(folder), join(folder, 'final-tiktok.mp4'), () => undefined)).toMatchObject({ state: 'failed', retryable: true });
  });

  it('sends a large file in order, 206 for each chunk and 201 for the last', async () => {
    mock = await startMock();
    const dir = mkdtempSync(join(tmpdir(), 'rk-chunks-'));
    const file = join(dir, 'big.mp4');
    writeFileSync(file, Buffer.alloc(25_000_001, 1));
    const plan = planChunks(25_000_001, 10_000_000);
    // force chunking below the 64 MB single-chunk ceiling to exercise the protocol
    const forced = { chunkSize: 10_000_000, count: 2, ranges: [[0, 9_999_999], [10_000_000, 25_000_000]] as const };
    expect(plan.count).toBe(1);
    await (await import('../src/tiktok')).initPost({ base: mock.base, token: { accessToken: 'good-token' } }, 'draft', { source_info: { source: 'FILE_UPLOAD', video_size: 25_000_001, chunk_size: 10_000_000, total_chunk_count: 2 } });
    const uploadUrl = `${mock.base}/upload?token=abc`;
    await uploadChunks({ base: mock.base, token: { accessToken: 'good-token' } }, uploadUrl, file, forced);
    const puts = mock.requests.filter((r) => r.method === 'PUT').map((r) => r.headers['content-range']);
    expect(puts).toEqual(['bytes 0-9999999/25000001', 'bytes 10000000-25000000/25000001']);
    expect(mock.received()).toBe(25_000_001);
  });

  it('a live run without a token says where to put one', () => {
    const { work } = exported();
    writeQueue(work, []);
    const choose = connectorChooser(work, true, { RK_TIKTOK_TOKEN_FILE: join(work, 'none.json') });
    expect(() => choose({ platform: 'tiktok' } as QueueItem)).toThrow(/RK_TIKTOK_ACCESS_TOKEN/);
    expect(choose({ platform: 'reels' } as QueueItem).id).toBe('outbox');
  });
});
