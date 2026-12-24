import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { addManual, addSnapshot, atDay, engagement, fetchMetrics, followersFor, linkPost, metricsFile, metricsRows, reach, readMetrics, relativeIndex, setReference, tiktokId, type MetricsStore } from '../src/metrics';
import { readQueue } from '../src/publish';
import { after, POSTED_AT, postedWork } from './posted';
import { startMock, type Mock } from './tiktok-mock';

describe('the numbers', () => {
  it('engagement, reach and the index against the reference', () => {
    expect(engagement({ views: 1000, likes: 80, comments: 10, shares: 10 })).toBeCloseTo(0.1);
    expect(engagement({ views: 1000 })).toBeUndefined();
    expect(engagement({ views: 0, likes: 3 })).toBeUndefined();
    expect(reach(6000, 1000)).toBe(6);
    expect(reach(6000, 0)).toBeUndefined();
    // the reference went 4× its followers; the remake 6×: 1.5 times as far
    expect(relativeIndex(6000, 1000, { views: 1_200_000, followers: 300_000, at: POSTED_AT })).toBeCloseTo(1.5);
    expect(relativeIndex(6000, undefined, { views: 1_200_000, followers: 300_000, at: POSTED_AT })).toBeUndefined();
    expect(relativeIndex(6000, 1000, undefined)).toBeUndefined();
  });

  it('day d is the first reading from d days (less 3 hours) on, before d + 1 days', () => {
    const s = [after(0, 2), after(0, 22), after(1, 5), after(6, 23), after(8)].map((at, i) => ({ at, views: i, source: 'manual' as const }));
    expect(atDay(s, POSTED_AT, 1)?.views).toBe(1); // 22 h counts for day 1
    expect(atDay(s, POSTED_AT, 7)?.views).toBe(3); // 6 d 23 h counts for day 7
    expect(atDay(s, POSTED_AT, 3)).toBeUndefined();
  });

  it('a second reading from the same source within an hour replaces the first; readings stay in time order', () => {
    const store: MetricsStore = { posts: {} };
    addSnapshot(store, 'a', { at: after(1), views: 10, source: 'tiktok' });
    addSnapshot(store, 'a', { at: after(0), views: 5, source: 'manual' });
    addSnapshot(store, 'a', { at: after(1, 0.5), views: 12, source: 'tiktok' });
    addSnapshot(store, 'a', { at: after(1, 0.5), views: 11, source: 'manual' });
    expect(store.posts.a?.snapshots.map((s) => `${s.source}:${s.views}`)).toEqual(['manual:5', 'tiktok:12', 'manual:11']);
  });

  it('without its own count, a reading divides by the latest follower count known on the same platform', () => {
    const store: MetricsStore = { posts: { a: { snapshots: [{ at: after(1), views: 1, followers: 900, source: 'tiktok' }, { at: after(3), views: 2, followers: 1000, source: 'tiktok' }] }, r: { snapshots: [{ at: after(2), views: 1, followers: 50, source: 'manual' }] } } };
    const platform = (id: string) => (id === 'r' ? 'reels' : id === 's1' ? 'shorts' : 'tiktok');
    expect(followersFor(store, platform, 'b', { at: after(2), views: 5, source: 'manual' })).toBe(900);
    expect(followersFor(store, platform, 'b', { at: after(5), views: 5, source: 'manual' })).toBe(1000);
    expect(followersFor(store, platform, 'b', { at: after(0), views: 5, source: 'manual' })).toBe(900);
    // nothing known on Shorts: TikTok's count is never used for it
    expect(followersFor(store, platform, 's1', { at: after(5), views: 5, source: 'manual' })).toBeUndefined();
  });

  it('reads the id out of a TikTok link', () => {
    expect(tiktokId('https://www.tiktok.com/@ten.kenh/video/7300000000000000001?is_from_webapp=1')).toBe('7300000000000000001');
    expect(tiktokId(' 7300000000000000002 ')).toBe('7300000000000000002');
    expect(tiktokId('https://vm.tiktok.com/ZMabc/')).toBeUndefined();
  });
});

describe('the store', () => {
  it('a reading typed by hand, the reference, a link; unknown posts and bad times are refused', () => {
    const { work } = postedWork([{ id: 'tiktok-a-1' }, { id: 'reels-a-2', platform: 'reels', connector: 'outbox', publishId: 'outbox-reels-a-2' }]);
    expect(addManual(work, 'nope', { views: 1 }).problems[0]).toContain('tiktok-a-1, reels-a-2');
    expect(addManual(work, 'reels-a-2', { views: 1, at: 'hôm qua' }).ok).toBe(false);
    expect(addManual(work, 'reels-a-2', { views: 500, likes: 40, followers: 200, avgWatchSeconds: 9.5, at: after(1), postedAt: '2026-12-17T10:00:00+07:00' }, new Date(after(1)))).toEqual({ ok: true, problems: [] });
    setReference(work, { views: 1_200_000, followers: 300_000, url: 'https://www.tiktok.com/@mau/video/1' }, new Date(after(0)));
    expect(linkPost(work, 'tiktok-a-1', 'https://www.tiktok.com/@ten/video/7300000000000000009')).toMatchObject({ ok: true, postId: '7300000000000000009' });
    expect(linkPost(work, 'tiktok-a-1', 'không phải link').ok).toBe(false);
    const store = readMetrics(work);
    expect(store.reference).toMatchObject({ views: 1_200_000, followers: 300_000 });
    expect(store.posts['reels-a-2']).toEqual({ postedAt: '2026-12-17T03:00:00.000Z', snapshots: [{ at: after(1), views: 500, likes: 40, followers: 200, avgWatchSeconds: 9.5, source: 'manual' }] });
    expect(store.posts['tiktok-a-1']?.postId).toBe('7300000000000000009');
  });

  it('the table: latest numbers, the index, and which posts have had no reading for 24 hours', () => {
    const { work } = postedWork([{ id: 'tiktok-a-1', postIds: ['7300000000000000001'] }, { id: 'reels-a-2', platform: 'reels', connector: 'outbox', publishId: 'outbox-reels-a-2' }, { id: 'tiktok-a-3', state: 'queued', at: after(9) }]);
    setReference(work, { views: 1_200_000, followers: 300_000 });
    addManual(work, 'tiktok-a-1', { views: 6000, likes: 500, comments: 50, shares: 50, followers: 1000, at: after(7) });
    const rows = metricsRows(readQueue(work), readMetrics(work), new Date(after(7, 2)));
    expect(rows.map((r) => r.id)).toEqual(['tiktok-a-1', 'reels-a-2']);
    expect(rows[0]).toMatchObject({ day: 7, postId: '7300000000000000001', due: false, via: 'api', lastAgeHours: 2, followers: 1000 });
    expect(rows[0]?.engagement).toBeCloseTo(0.1);
    expect(rows[0]?.index).toBeCloseTo(1.5);
    expect(rows[1]).toMatchObject({ due: true, via: 'manual' });
    expect(metricsRows(readQueue(work), readMetrics(work), new Date(after(8, 1)))[0]?.due).toBe(true);
  });
});

describe('rk metrics fetch against a stand-in of the Display API', () => {
  let mock: Mock | undefined;
  afterEach(async () => {
    await mock?.close();
    mock = undefined;
  });

  const queue = () =>
    postedWork([
      { id: 'tiktok-a-1', postIds: ['7300000000000000001'], publishId: 'v_pub_1' },
      { id: 'tiktok-a-2', state: 'inbox', publishId: 'v_pub_123' },
      { id: 'reels-a-3', platform: 'reels', connector: 'outbox', publishId: 'outbox-reels-a-3' },
      { id: 'tiktok-a-4', connector: 'outbox', publishId: 'outbox-tiktok-a-4' },
    ]);

  it('without --live sends nothing and says what it would ask', async () => {
    const { work } = queue();
    const r = await fetchMetrics(work, undefined);
    expect(r.live).toBe(false);
    expect(r.requests).toEqual([
      { method: 'POST', endpoint: '/v2/post/publish/status/fetch/', body: { publish_id: 'v_pub_123' }, for: 'tiktok-a-2' },
      { method: 'POST', endpoint: '/v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count', body: { filters: { video_ids: ['7300000000000000001'] } } },
      { method: 'GET', endpoint: '/v2/user/info/?fields=follower_count,video_count' },
    ]);
    expect(r.manual).toEqual(['reels-a-3']);
    expect([...r.unlinked].sort()).toEqual(['tiktok-a-2', 'tiktok-a-4']);
    expect(existsSync(metricsFile(work))).toBe(false);
  });

  it('asks at most 20 ids a request', async () => {
    const { work } = postedWork(Array.from({ length: 21 }, (_, i) => ({ id: `t-${i}`, postIds: [`73000000000000000${String(i).padStart(2, '0')}`] })));
    const r = await fetchMetrics(work, undefined);
    const sizes = r.requests.filter((q) => q.endpoint.startsWith('/v2/video/query/')).map((q) => (q.body as { filters: { video_ids: string[] } }).filters.video_ids.length);
    expect(sizes).toEqual([20, 1]);
  });

  it('live: links a draft finished in the app, reads every linked video with the follower count, keeps int64 ids exact', async () => {
    mock = await startMock({
      statuses: [{ status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7300000000000000002'] }],
      followers: 1000,
      videos: [
        { id: '7300000000000000001', create_time: 1_797_498_000, view_count: 6000, like_count: 500, comment_count: 50, share_count: 50 },
        { id: '7300000000000000002', create_time: 1_797_501_600, view_count: 1500, like_count: 90, comment_count: 6, share_count: 4 },
      ],
    });
    const { work } = queue();
    const now = new Date(after(7));
    const r = await fetchMetrics(work, { tiktok: { base: mock.base, token: { accessToken: 'good-token' } } }, now);
    expect(r.linked).toEqual([{ id: 'tiktok-a-2', postId: '7300000000000000002' }]);
    expect(r.read).toEqual([{ id: 'tiktok-a-1', views: 6000 }, { id: 'tiktok-a-2', views: 1500 }]);
    expect(r.unlinked).toEqual(['tiktok-a-4']);
    expect(r.missing).toEqual([]);
    const store = readMetrics(work);
    expect(store.posts['tiktok-a-1']).toEqual({ postedAt: new Date(1_797_498_000_000).toISOString(), snapshots: [{ at: now.toISOString(), views: 6000, likes: 500, comments: 50, shares: 50, followers: 1000, source: 'tiktok' }] });
    expect(store.posts['tiktok-a-2']?.postId).toBe('7300000000000000002');
    const q = readQueue(work).find((i) => i.id === 'tiktok-a-2');
    expect(q).toMatchObject({ state: 'posted', postIds: ['7300000000000000002'] });
    expect(q?.history.at(-1)?.event).toBe('metrics: PUBLISH_COMPLETE, post 7300000000000000002');
    // the documented shapes: fields in the query string, string ids in the body, user info a GET with no body
    const query = mock.requests.find((x) => x.path === '/v2/video/query/');
    expect(query?.url).toBe('/v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count');
    expect(JSON.parse(query?.body.toString() ?? '{}')).toEqual({ filters: { video_ids: ['7300000000000000001', '7300000000000000002'] } });
    const info = mock.requests.find((x) => x.path === '/v2/user/info/');
    expect(info).toMatchObject({ method: 'GET', url: '/v2/user/info/?fields=follower_count,video_count' });
    expect(info?.body.length).toBe(0);
    expect(info?.headers['content-type']).toBeUndefined();
    // a second fetch within the hour keeps one reading
    await fetchMetrics(work, { tiktok: { base: mock.base, token: { accessToken: 'good-token' } } }, new Date(after(7, 0.5)));
    expect(readMetrics(work).posts['tiktok-a-1']?.snapshots.length).toBe(1);
  });

  it('live: without the user.info.stats scope the readings still count, with a note; a video TikTok does not return is listed', async () => {
    mock = await startMock({ userInfoError: 'scope_not_authorized', videos: [{ id: '7300000000000000001', create_time: 1_797_498_000, view_count: 42 }] });
    const { work } = postedWork([{ id: 'a', postIds: ['7300000000000000001'] }, { id: 'b', postIds: ['7300000000000000003'] }]);
    const r = await fetchMetrics(work, { tiktok: { base: mock.base, token: { accessToken: 'good-token' } } }, new Date(after(1)));
    expect(r.read).toEqual([{ id: 'a', views: 42 }]);
    expect(r.missing).toEqual(['b']);
    expect(r.notes[0]).toContain('scope_not_authorized');
    expect(readMetrics(work).posts.a?.snapshots[0]).toEqual({ at: after(1), views: 42, source: 'tiktok' });
  });

  it('live: refreshes an expired token for the query and saves the new one', async () => {
    mock = await startMock({ tokens: ['other'], followers: 10, videos: [{ id: '7300000000000000001', create_time: 1_797_498_000, view_count: 7 }] });
    const { work } = postedWork([{ id: 'a', postIds: ['7300000000000000001'] }]);
    const saved: string[] = [];
    const r = await fetchMetrics(work, { tiktok: { base: mock.base, token: { accessToken: 'expired', refreshToken: 'refresh-1' }, clientKey: 'k', clientSecret: 's', onToken: (t) => saved.push(t.refreshToken ?? '') } });
    expect(r.read).toEqual([{ id: 'a', views: 7 }]);
    expect(saved).toEqual(['refresh-2']);
    expect(JSON.parse(readFileSync(metricsFile(work), 'utf8')).posts.a.snapshots[0].followers).toBe(10);
  });
});
