/**
 * `rk metrics` (P2-6): the numbers of every posted video, kept per work directory in metrics/metrics.json.
 *
 *   rk metrics [list]                          the table: latest numbers, the age of the last reading, which need one
 *   rk metrics ref --views N --followers N     the reference video's numbers (its views and its account's followers)
 *   rk metrics add <post> --views N [...]      a reading typed by hand (Reels, Shorts, or TikTok before the app exists)
 *   rk metrics link <post> <id|url>            the platform's id of a post (a TikTok draft finished in the app)
 *   rk metrics fetch [--live]                  readings through the platforms' APIs; without --live it only says what it
 *                                              would ask, and nothing leaves the machine
 *
 * TikTok's Display API gives views, likes, comments and shares of the creator's own videos (scope video.list) and the
 * follower count (user.info.stats). Instagram's insights give a Reel's views, likes, comments, shares and saves
 * (instagram_manage_insights; up to 48 hours late) and followers_count; YouTube's videos.list the views, likes and
 * comments of a Short (counts as strings) and channels.list the subscribers. Watch time stays a typed field
 * (--avg-watch): TikTok does not give it, and Meta does not document the unit of ig_reels_avg_watch_time.
 * A reading a day is the aim (a daily `rk metrics fetch --live` from cron); a post whose last reading is older than
 * 24 hours shows as due.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { followersCount, reelInsights, type MetaClient } from './instagram';
import { readQueue, writeQueue, type QueueItem } from './publish';
import { fetchStatus, followerCount, MAX_VIDEO_IDS, queryVideos, TikTokError, USER_INFO, VIDEO_QUERY, type TikTokClient } from './tiktok';
import { subscriberCount, videoStats, youtubeId, type YouTubeClient } from './youtube';

export type Source = 'manual' | 'tiktok' | 'instagram' | 'youtube';

export interface Snapshot {
  readonly at: string;
  readonly views: number;
  readonly likes?: number;
  readonly comments?: number;
  readonly shares?: number;
  /** the posting account's followers when the reading was taken */
  readonly followers?: number;
  readonly avgWatchSeconds?: number;
  /** Instagram: saves */
  readonly saved?: number;
  readonly source: Source;
}

export interface Reference {
  readonly views: number;
  /** followers of the account that posted the reference */
  readonly followers: number;
  readonly likes?: number;
  readonly comments?: number;
  readonly shares?: number;
  readonly url?: string;
  readonly at: string;
}

export interface PostMetrics {
  /** the platform's id of the post (TikTok: the video id, an int64 kept as a string) */
  postId?: string;
  /** when the post went out, if known better than the queue's time (TikTok's create_time, or --posted-at) */
  postedAt?: string;
  snapshots: Snapshot[];
}

export interface MetricsStore {
  reference?: Reference;
  posts: Record<string, PostMetrics>;
}

const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export const metricsFile = (work: string): string => join(work, 'metrics', 'metrics.json');

export const readMetrics = (work: string): MetricsStore => {
  const file = metricsFile(work);
  if (!existsSync(file)) return { posts: {} };
  const j = JSON.parse(readFileSync(file, 'utf8')) as Partial<MetricsStore>;
  return { ...(j.reference ? { reference: j.reference } : {}), posts: j.posts ?? {} };
};

/** Written to a temporary file and renamed, as the queue is. */
export const writeMetrics = (work: string, store: MetricsStore): void => {
  const file = metricsFile(work);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(store, null, 2));
  renameSync(`${file}.tmp`, file);
};

const postOf = (store: MetricsStore, id: string): PostMetrics => (store.posts[id] ??= { snapshots: [] });

/**
 * Adds a reading in time order. A reading from the same source within an hour of another replaces it, so running a
 * fetch twice keeps one point.
 */
export const addSnapshot = (store: MetricsStore, id: string, s: Snapshot): void => {
  const post = postOf(store, id);
  const t = Date.parse(s.at);
  post.snapshots = post.snapshots.filter((x) => !(x.source === s.source && Math.abs(Date.parse(x.at) - t) < HOUR));
  post.snapshots.push(s);
  post.snapshots.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
};

/** (likes + comments + shares) ÷ views; undefined without views or without any of the three. */
export const engagement = (s: Pick<Snapshot, 'views' | 'likes' | 'comments' | 'shares'>): number | undefined => {
  if (!(s.views > 0) || (s.likes === undefined && s.comments === undefined && s.shares === undefined)) return undefined;
  return ((s.likes ?? 0) + (s.comments ?? 0) + (s.shares ?? 0)) / s.views;
};

/** views ÷ followers: how far a video went beyond the account's own audience. */
export const reach = (views: number, followers: number | undefined): number | undefined => (followers && followers > 0 ? views / followers : undefined);

/** The remake's reach over the reference's: 1 = as far as the reference went for its account, 2 = twice as far. */
export const relativeIndex = (views: number, followers: number | undefined, ref: Reference | undefined): number | undefined => {
  const mine = reach(views, followers);
  const theirs = ref ? reach(ref.views, ref.followers) : undefined;
  return mine !== undefined && theirs ? mine / theirs : undefined;
};

/** The followers to divide by: the reading's own, else the latest count known on the same platform at that time. */
export const followersFor = (store: MetricsStore, platformOf: (id: string) => string | undefined, id: string, s: Snapshot): number | undefined => {
  if (s.followers !== undefined) return s.followers;
  const platform = platformOf(id);
  const t = Date.parse(s.at);
  const known = Object.entries(store.posts)
    .filter(([pid]) => platformOf(pid) === platform)
    .flatMap(([, p]) => p.snapshots)
    .filter((x) => x.followers !== undefined)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return (known.filter((x) => Date.parse(x.at) <= t).at(-1) ?? known[0])?.followers;
};

/** When a post went out: the time TikTok gives or the one typed, else the time it was queued for. */
export const postedAt = (item: QueueItem, post: PostMetrics | undefined): string => post?.postedAt ?? item.at;

/**
 * The reading for day `d` after posting: the first one taken from (d days − 3 hours) on and before d + 1 days, so a
 * daily reading at about the hour of posting counts for its day.
 */
export const atDay = (snapshots: readonly Snapshot[], posted: string, d: number): Snapshot | undefined => {
  const p = Date.parse(posted);
  return snapshots.find((s) => {
    const t = Date.parse(s.at) - p;
    return t >= d * DAY - 3 * HOUR && t < (d + 1) * DAY;
  });
};

/** The TikTok id in a video link (https://www.tiktok.com/@name/video/7300000000000000001), or the id itself. */
export const tiktokId = (s: string): string | undefined => /\/video\/(\d{6,})/.exec(s)?.[1] ?? (/^\d{6,}$/.test(s.trim()) ? s.trim() : undefined);

export interface MetricsRow {
  readonly id: string;
  readonly platform: string;
  readonly state: string;
  readonly postId?: string;
  readonly postedAt: string;
  /** whole days since posting */
  readonly day: number;
  readonly last?: Snapshot;
  readonly lastAgeHours?: number;
  readonly followers?: number;
  readonly engagement?: number;
  readonly index?: number;
  /** no reading in the last 24 hours */
  readonly due: boolean;
  /** how the next reading comes: the platform's API (rk metrics fetch --live), or typed by hand */
  readonly via: 'api' | 'manual';
}

/** Posts worth reading: out on the platform (posted or in the TikTok inbox), or with readings already. */
export const trackedItems = (items: readonly QueueItem[], store: MetricsStore): QueueItem[] =>
  items.filter((i) => i.state === 'posted' || i.state === 'inbox' || (store.posts[i.id]?.snapshots.length ?? 0) > 0);

export const postIdOf = (item: QueueItem, store: MetricsStore): string | undefined => store.posts[item.id]?.postId ?? item.postIds?.[0];

/** The id an API can read: TikTok's video id, Instagram's media id (only a Reel rk published has one), YouTube's video id. */
export const apiIdOf = (item: QueueItem, store: MetricsStore): string | undefined => {
  const id = postIdOf(item, store);
  if (!id) return undefined;
  if (item.platform === 'reels') return /^\d+$/.test(id) ? id : undefined;
  if (item.platform === 'shorts') return youtubeId(id);
  return id;
};

export const metricsRows = (items: readonly QueueItem[], store: MetricsStore, now = new Date()): MetricsRow[] => {
  const platformOf = (id: string) => items.find((i) => i.id === id)?.platform;
  return trackedItems(items, store).map((item) => {
    const post = store.posts[item.id];
    const posted = postedAt(item, post);
    const last = post?.snapshots.at(-1);
    const followers = last ? followersFor(store, platformOf, item.id, last) : undefined;
    const postId = postIdOf(item, store);
    const lastAge = last ? (now.getTime() - Date.parse(last.at)) / HOUR : undefined;
    return {
      id: item.id,
      platform: item.platform,
      state: item.state,
      ...(postId ? { postId } : {}),
      postedAt: posted,
      day: Math.max(0, Math.floor((now.getTime() - Date.parse(posted)) / DAY)),
      ...(last ? { last, lastAgeHours: Math.round((lastAge ?? 0) * 10) / 10, followers, engagement: engagement(last), index: relativeIndex(last.views, followers, store.reference) } : {}),
      due: Date.parse(posted) <= now.getTime() && (lastAge === undefined || lastAge >= 24),
      via: apiIdOf(item, store) || (item.platform === 'tiktok' && item.publishId && !item.publishId.startsWith('outbox-')) ? 'api' : 'manual',
    };
  });
};

export interface FetchRequest {
  readonly method: 'POST' | 'GET';
  readonly endpoint: string;
  readonly body?: unknown;
  readonly for?: string;
}

export interface FetchResult {
  readonly live: boolean;
  /** what was (or, without --live, would be) asked of the platforms */
  readonly requests: readonly FetchRequest[];
  /** posts that got a reading */
  readonly read: readonly { id: string; views: number }[];
  /** TikTok drafts whose post id appeared since (finished in the app) */
  readonly linked: readonly { id: string; postId: string }[];
  /** posts the API cannot read yet: no post id (link it: rk metrics link) */
  readonly unlinked: readonly string[];
  /** ids the platform did not return: deleted, private, or posted from another account */
  readonly missing: readonly string[];
  /** posts only readable by hand (rk metrics add) */
  readonly manual: readonly string[];
  readonly notes: readonly string[];
}

/** The live clients; a platform without one is skipped with a note. Without the object nothing is sent at all. */
export interface Clients {
  readonly tiktok?: TikTokClient;
  readonly meta?: MetaClient;
  readonly youtube?: YouTubeClient;
  /** why a platform has no client (no token), for the notes */
  readonly missing?: Readonly<Record<string, string>>;
}

const errText = (e: unknown): string => (e instanceof TikTokError ? e.code : e instanceof Error ? e.message : String(e));

/**
 * One round of readings. TikTok: the status of drafts still without a post id, the follower count, the numbers of every
 * linked video. Reels: insights of each Reel rk published, and followers_count. Shorts: videos.list in fifties and the
 * subscriber count. Without clients nothing is sent: the result lists the requests it would make.
 */
export const fetchMetrics = async (work: string, clients: Clients | undefined, now = new Date()): Promise<FetchResult> => {
  const items = readQueue(work);
  const store = readMetrics(work);
  const tracked = trackedItems(items, store);
  const requests: FetchRequest[] = [];
  const notes: string[] = [];
  const linked: { id: string; postId: string }[] = [];
  const unlinked: string[] = [];
  const manual: string[] = [];
  const missing: string[] = [];
  const read: { id: string; views: number }[] = [];
  const at = now.toISOString();
  const skip = (platform: string, list: readonly QueueItem[]) => {
    if (!clients || !list.length) return false;
    const client = platform === 'tiktok' ? clients.tiktok : platform === 'reels' ? clients.meta : clients.youtube;
    if (client) return false;
    notes.push(`${platform}: ${clients.missing?.[platform] ?? 'chưa có token'}; bỏ qua ${list.map((i) => i.id).join(', ')}`);
    return true;
  };

  // TikTok
  const tiktok = tracked.filter((i) => i.platform === 'tiktok');
  const waiting = tiktok.filter((i) => !postIdOf(i, store) && i.publishId && !i.publishId.startsWith('outbox-'));
  unlinked.push(...tiktok.filter((i) => !postIdOf(i, store) && !waiting.includes(i)).map((i) => i.id));
  requests.push(...waiting.map((i): FetchRequest => ({ method: 'POST', endpoint: '/v2/post/publish/status/fetch/', body: { publish_id: i.publishId }, for: i.id })));
  const tt = clients?.tiktok;
  if (tt) {
    for (const item of waiting) {
      try {
        const s = await fetchStatus(tt, item.publishId as string);
        const first = s.postIds[0];
        if (first) {
          postOf(store, item.id).postId = first;
          item.postIds = [...s.postIds];
          if (s.status === 'PUBLISH_COMPLETE') item.state = 'posted';
          item.history.push({ at, event: `metrics: ${s.status}, post ${first}` });
          linked.push({ id: item.id, postId: first });
        } else unlinked.push(item.id);
      } catch (e) {
        unlinked.push(item.id);
        notes.push(`${item.id}: status ${errText(e)}`);
      }
    }
    if (linked.length) writeQueue(work, items);
  } else unlinked.push(...waiting.map((i) => i.id));
  const ttIds = tiktok.map((i) => ({ id: i.id, postId: postIdOf(i, store) })).filter((x): x is { id: string; postId: string } => !!x.postId);
  for (let i = 0; i < ttIds.length; i += MAX_VIDEO_IDS) requests.push({ method: 'POST', endpoint: VIDEO_QUERY, body: { filters: { video_ids: ttIds.slice(i, i + MAX_VIDEO_IDS).map((x) => x.postId) } } });
  if (ttIds.length) requests.push({ method: 'GET', endpoint: USER_INFO });
  if (tt && ttIds.length) {
    let followers: number | undefined;
    try {
      followers = await followerCount(tt);
    } catch (e) {
      // the follower count needs user.info.stats; the readings still count without it
      notes.push(`followers: ${errText(e)} (cần scope user.info.stats; chỉ số tương đối dùng số follower gần nhất đã biết)`);
    }
    const stats = await queryVideos(tt, ttIds.map((x) => x.postId));
    for (const { id, postId } of ttIds) {
      const v = stats.find((s) => s.id === postId);
      if (!v || v.views === undefined) {
        missing.push(id);
        continue;
      }
      const post = postOf(store, id);
      if (!post.postedAt && v.createTime) post.postedAt = new Date(v.createTime * 1000).toISOString();
      addSnapshot(store, id, { at, views: v.views, ...(v.likes !== undefined ? { likes: v.likes } : {}), ...(v.comments !== undefined ? { comments: v.comments } : {}), ...(v.shares !== undefined ? { shares: v.shares } : {}), ...(followers !== undefined ? { followers } : {}), source: 'tiktok' });
      read.push({ id, views: v.views });
    }
  } else skip('tiktok', ttIds.length ? tiktok : []);

  // Instagram Reels: only a Reel rk published has a media id the insights take
  const reels = tracked.filter((i) => i.platform === 'reels');
  const reelIds = reels.map((i) => ({ id: i.id, mediaId: apiIdOf(i, store) })).filter((x): x is { id: string; mediaId: string } => !!x.mediaId);
  manual.push(...reels.filter((i) => !apiIdOf(i, store)).map((i) => i.id));
  requests.push(...reelIds.map((x): FetchRequest => ({ method: 'GET', endpoint: `/{version}/${x.mediaId}/insights?metric=views,likes,comments,shares,saved`, for: x.id })));
  if (reelIds.length) requests.push({ method: 'GET', endpoint: '/{version}/{ig-user-id}?fields=followers_count' });
  const meta = clients?.meta;
  if (meta && reelIds.length) {
    const followers = await followersCount(meta).catch((e: unknown) => {
      notes.push(`reels followers: ${errText(e)}`);
      return undefined;
    });
    for (const { id, mediaId } of reelIds) {
      try {
        const v = await reelInsights(meta, mediaId);
        if (v.views === undefined) {
          missing.push(id);
          continue;
        }
        addSnapshot(store, id, { at, views: v.views, ...(v.likes !== undefined ? { likes: v.likes } : {}), ...(v.comments !== undefined ? { comments: v.comments } : {}), ...(v.shares !== undefined ? { shares: v.shares } : {}), ...(v.saved !== undefined ? { saved: v.saved } : {}), ...(followers !== undefined ? { followers } : {}), source: 'instagram' });
        read.push({ id, views: v.views });
      } catch (e) {
        missing.push(id);
        notes.push(`${id}: insights ${errText(e)}`);
      }
    }
  } else skip('reels', reelIds.length ? reels : []);

  // YouTube Shorts
  const shorts = tracked.filter((i) => i.platform === 'shorts');
  const ytIds = shorts.map((i) => ({ id: i.id, videoId: apiIdOf(i, store) })).filter((x): x is { id: string; videoId: string } => !!x.videoId);
  manual.push(...shorts.filter((i) => !apiIdOf(i, store)).map((i) => i.id));
  for (let i = 0; i < ytIds.length; i += 50) requests.push({ method: 'GET', endpoint: `videos?part=statistics,snippet&id=${ytIds.slice(i, i + 50).map((x) => x.videoId).join(',')}` });
  if (ytIds.length) requests.push({ method: 'GET', endpoint: 'channels?part=statistics&mine=true' });
  const yt = clients?.youtube;
  if (yt && ytIds.length) {
    const followers = await subscriberCount(yt).catch((e: unknown) => {
      notes.push(`shorts subscribers: ${errText(e)}`);
      return undefined;
    });
    const stats = await videoStats(yt, ytIds.map((x) => x.videoId));
    for (const { id, videoId } of ytIds) {
      const v = stats.find((s) => s.id === videoId);
      if (!v || v.views === undefined) {
        missing.push(id);
        continue;
      }
      const post = postOf(store, id);
      if (!post.postedAt && v.publishedAt) post.postedAt = new Date(v.publishedAt).toISOString();
      addSnapshot(store, id, { at, views: v.views, ...(v.likes !== undefined ? { likes: v.likes } : {}), ...(v.comments !== undefined ? { comments: v.comments } : {}), ...(followers !== undefined ? { followers } : {}), source: 'youtube' });
      read.push({ id, views: v.views });
    }
  } else skip('shorts', ytIds.length ? shorts : []);

  if (clients) writeMetrics(work, store);
  return { live: !!clients, requests, read, linked, unlinked, missing, manual, notes };
};

export interface ManualReading {
  readonly views: number;
  readonly likes?: number;
  readonly comments?: number;
  readonly shares?: number;
  readonly followers?: number;
  readonly avgWatchSeconds?: number;
  readonly at?: string;
  readonly postedAt?: string;
}

const badTime = (s: string | undefined): boolean => s !== undefined && Number.isNaN(Date.parse(s));

/** A reading typed by hand for a post of the queue. */
export const addManual = (work: string, id: string, r: ManualReading, now = new Date()): { ok: boolean; problems: string[] } => {
  const items = readQueue(work);
  if (!items.some((i) => i.id === id)) return { ok: false, problems: [`không có bài ${id} trong hàng đợi (${items.map((i) => i.id).join(', ') || 'trống'}); thêm bằng rk publish add`] };
  if (badTime(r.at) || badTime(r.postedAt)) return { ok: false, problems: ['--at / --posted-at không phải thời điểm hợp lệ (ISO, ví dụ 2026-12-24T09:00:00+07:00)'] };
  const store = readMetrics(work);
  if (r.postedAt) postOf(store, id).postedAt = new Date(r.postedAt).toISOString();
  const { at, postedAt: _p, ...numbers } = r;
  addSnapshot(store, id, { at: new Date(at ?? now).toISOString(), ...numbers, source: 'manual' });
  writeMetrics(work, store);
  return { ok: true, problems: [] };
};

export const setReference = (work: string, r: Omit<Reference, 'at'>, now = new Date()): void => {
  const store = readMetrics(work);
  store.reference = { ...r, at: now.toISOString() };
  writeMetrics(work, store);
};

/** Records the platform's id of a post; a TikTok id is taken from a video link as well. */
export const linkPost = (work: string, id: string, idOrUrl: string): { ok: boolean; postId?: string; problems: string[] } => {
  const items = readQueue(work);
  const item = items.find((i) => i.id === id);
  if (!item) return { ok: false, problems: [`không có bài ${id} trong hàng đợi`] };
  const postId = item.platform === 'tiktok' ? tiktokId(idOrUrl) : item.platform === 'shorts' ? youtubeId(idOrUrl) : idOrUrl.trim();
  if (!postId) return { ok: false, problems: [item.platform === 'shorts' ? `không đọc được id YouTube từ "${idOrUrl}" (dán link https://youtube.com/shorts/<id>)` : `không đọc được id video TikTok từ "${idOrUrl}" (dán link https://www.tiktok.com/@tên/video/<số>)`] };
  const store = readMetrics(work);
  postOf(store, id).postId = postId;
  writeMetrics(work, store);
  return { ok: true, postId, problems: [] };
};
