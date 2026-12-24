/**
 * `rk publish` (P2-1, P2-4): a local queue of posts, each one an export folder of `rk export` with a time to go out.
 *
 *   rk publish add <export/tiktok> [--at ISO] [--mode draft|direct] [--privacy LEVEL]
 *   rk publish list
 *   rk publish run [--live]        posts what is due; without --live nothing leaves the machine (the outbox connector)
 *
 * The queue lives in <work>/publish/queue.json. A post is never sent twice: once a platform gave an id for it (TikTok's
 * publish_id, Instagram's container, YouTube's upload session), a later run only follows that id up.
 *
 * Live connectors (--live): TikTok (Content Posting API), Instagram Reels (Instagram Platform, --mode direct only:
 * the API has no drafts) and YouTube Shorts (Data API; --mode draft uploads as private). Anything else goes to the
 * outbox. Tokens come from the environment or a token file under ~/.rk (mode 600); none of it is ever printed or
 * committed:
 *   TikTok   RK_TIKTOK_ACCESS_TOKEN [RK_TIKTOK_REFRESH_TOKEN RK_TIKTOK_CLIENT_KEY RK_TIKTOK_CLIENT_SECRET] | RK_TIKTOK_TOKEN_FILE
 *   Reels    RK_IG_ACCESS_TOKEN RK_IG_USER_ID | RK_IG_TOKEN_FILE (~/.rk/instagram-token.json)
 *   Shorts   RK_YT_ACCESS_TOKEN [RK_YT_REFRESH_TOKEN RK_YT_CLIENT_ID RK_YT_CLIENT_SECRET] | RK_YT_TOKEN_FILE
 *
 * The AI label (P2-5): a post with AI clips carries the platform's flag where the route has one (TikTok direct
 * is_aigc, Reels is_ai_generated, Shorts containsSyntheticMedia); elsewhere (TikTok inbox drafts, the outbox) it is a
 * reminder the creator confirms once the label is on: rk publish confirm <id> --ai-label.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { todosLeft } from './draft';
import { containerStatus, createReelContainer, MAX_REEL_BYTES, META_API, META_UPLOAD, META_VERSION, MetaError, permalinkOf, publishContainer, publishingQuota, reelContainerBody, uploadReel, type MetaClient } from './instagram';
import { creatorInfo, directBody, fetchStatus, inboxBody, initPost, planChunks, TIKTOK_API, TikTokError, uploadChunks, type TikTokClient, type Token } from './tiktok';
import { GOOGLE_TOKEN, PRIVACY, sendVideo, shortResource, startUpload, YouTubeError, YT_API, YT_UPLOAD, type YouTubeClient } from './youtube';

export type Platform = 'tiktok' | 'reels' | 'shorts';
export type State = 'queued' | 'sent' | 'inbox' | 'posted' | 'failed';

export interface QueueItem {
  readonly id: string;
  readonly folder: string;
  readonly platform: Platform;
  readonly at: string;
  readonly mode: 'draft' | 'direct';
  readonly privacy?: string;
  readonly title: string;
  readonly isAigc: boolean;
  state: State;
  publishId?: string;
  postIds?: string[];
  connector?: string;
  attempts: number;
  lastError?: string;
  history: { at: string; event: string }[];
  /** the public address of the post, when the platform gives one */
  url?: string;
  /** for a post with AI clips: set through the platform's API, or a reminder for the creator */
  aiLabel?: 'api' | 'manual';
  /** when the creator confirmed turning the AI label on by hand */
  aiConfirmedAt?: string;
  /** YouTube's resumable upload session, kept until the upload finished (never printed) */
  uploadSession?: string;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8')) as unknown;

/** The fields of post.md that rk export wrote: title, description, hashtags. */
export const parsePost = (md: string): { title: string; description: string; hashtags: string } => {
  const field = (label: string) => new RegExp(`^- ${label}:\\s*(.*)$`, 'm').exec(md)?.[1]?.trim() ?? '';
  return { title: field('Tiêu đề / dòng đầu'), description: field('Mô tả'), hashtags: field('Hashtag') };
};

/** The caption TikTok shows: title, description and hashtags, at most 2,200 UTF-16 units. */
export const captionOf = (p: { title: string; description: string; hashtags: string }): string => {
  const tags = p.hashtags.split(/[\s,]+/).filter(Boolean).map((t) => (t.startsWith('#') ? t : `#${t}`)).join(' ');
  return [p.title, p.description, tags].filter(Boolean).join('\n\n').slice(0, 2200);
};

export const queueFile = (work: string): string => join(work, 'publish', 'queue.json');
export const readQueue = (work: string): QueueItem[] => (existsSync(queueFile(work)) ? (readJson(queueFile(work)) as QueueItem[]) : []);
/** Written to a temporary file and renamed, so a crash never leaves half a queue. */
export const writeQueue = (work: string, items: readonly QueueItem[]): void => {
  const file = queueFile(work);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(items, null, 2));
  renameSync(`${file}.tmp`, file);
};

const PLATFORMS: Platform[] = ['tiktok', 'reels', 'shorts'];

export interface AddOptions {
  readonly work: string;
  readonly folder: string;
  readonly at?: string;
  readonly mode?: 'draft' | 'direct';
  readonly privacy?: string;
  readonly now?: Date;
}

export const addToQueue = (o: AddOptions): { ok: boolean; item?: QueueItem; problems: string[] } => {
  const folder = resolve(o.folder);
  const problems: string[] = [];
  const checksFile = join(folder, 'checks.json');
  const postFile = join(folder, 'post.md');
  if (!existsSync(checksFile) || !existsSync(postFile)) return { ok: false, problems: [`${folder} không phải thư mục của rk export (thiếu checks.json hoặc post.md)`] };
  const checks = readJson(checksFile) as Json;
  const platform = String(checks.platform) as Platform;
  if (!PLATFORMS.includes(platform)) problems.push(`nền tảng không rõ: ${String(checks.platform)}`);
  const errors = (Array.isArray(checks.checks) ? checks.checks.filter(isObj) : []).filter((c) => c.level === 'error').map((c) => String(c.message));
  if (errors.length) problems.push(...errors.map((e) => `checks.json còn lỗi: ${e}`));
  const post = parsePost(readFileSync(postFile, 'utf8'));
  for (const [k, v] of Object.entries(post)) if (!v || todosLeft(v).length) problems.push(`post.md: điền ${k === 'title' ? 'Tiêu đề / dòng đầu' : k === 'description' ? 'Mô tả' : 'Hashtag'}`);
  const videos = readdirSync(folder).filter((f) => f.endsWith('.mp4'));
  if (videos.length !== 1) problems.push(`cần đúng một file .mp4 trong ${folder} (có ${videos.length})`);
  const mode = o.mode ?? 'draft';
  if (mode === 'direct' && platform === 'tiktok' && !o.privacy) problems.push('đăng thẳng (--mode direct) cần --privacy: người đăng phải tự chọn quyền riêng tư (PUBLIC_TO_EVERYONE, MUTUAL_FOLLOW_FRIENDS, FOLLOWER_OF_CREATOR, SELF_ONLY)');
  if (mode === 'direct' && platform === 'shorts' && !(PRIVACY as readonly string[]).includes(o.privacy ?? '')) problems.push(`Shorts đăng thẳng cần --privacy ${PRIVACY.join('|')} (bản nháp --mode draft tải lên ở chế độ private)`);
  if (platform === 'reels' && o.privacy) problems.push('Reels không có lựa chọn quyền riêng tư qua API: bỏ --privacy (--mode direct đăng công khai, --mode draft để trong outbox)');
  const at = o.at ? new Date(o.at) : (o.now ?? new Date());
  if (Number.isNaN(at.getTime())) problems.push(`--at không phải thời điểm hợp lệ: ${o.at}`);
  if (problems.length) return { ok: false, problems };
  const isAigc = (Array.isArray(checks.checks) ? checks.checks.filter(isObj) : []).some((c) => c.id === 'ai-label');
  const queue = readQueue(o.work);
  const item: QueueItem = {
    id: `${platform}-${basename(dirname(folder)) === 'export' ? basename(dirname(dirname(folder))) : basename(folder)}-${queue.length + 1}`.replace(/[^\w.-]+/g, '-'),
    folder,
    platform,
    at: at.toISOString(),
    mode,
    ...(o.privacy ? { privacy: o.privacy } : {}),
    title: captionOf(post),
    isAigc,
    state: 'queued',
    attempts: 0,
    history: [{ at: (o.now ?? new Date()).toISOString(), event: 'queued' }],
  };
  writeQueue(o.work, [...queue, item]);
  return { ok: true, item, problems: [] };
};

export interface Outcome {
  readonly state: State;
  readonly publishId?: string;
  readonly postIds?: string[];
  readonly error?: string;
  readonly retryable?: boolean;
  readonly url?: string;
  /** how the AI label went out, for a post with AI clips */
  readonly aiLabel?: 'api' | 'manual';
  readonly note?: string;
}

export interface Connector {
  readonly id: string;
  /** posts a queued item, or follows up one that already has a publish_id; `save` writes the queue at once */
  send(item: QueueItem, video: string, save: () => void): Promise<Outcome>;
}

/** Nothing leaves the machine: the video and exactly what would be sent go to <work>/publish/outbox/<id>/. */
export const outboxConnector = (work: string): Connector => ({
  id: 'outbox',
  async send(item, video) {
    const dir = join(work, 'publish', 'outbox', item.id);
    mkdirSync(dir, { recursive: true });
    copyFileSync(video, join(dir, basename(video)));
    const size = readFileSync(video).length;
    const plan = planChunks(size);
    const request = item.platform === 'tiktok'
      ? item.mode === 'direct'
        ? { endpoint: '/v2/post/publish/video/init/', body: directBody({ title: item.title, privacy: item.privacy ?? 'SELF_ONLY', isAigc: item.isAigc }, size, plan) }
        : { endpoint: '/v2/post/publish/inbox/video/init/', body: inboxBody(size, plan), caption: item.title }
      : item.platform === 'reels'
        ? item.mode === 'direct'
          ? { endpoint: '/{ig-user-id}/media', body: reelContainerBody({ caption: item.title, isAigc: item.isAigc }), then: ['rupload: the bytes', 'status_code FINISHED', '/{ig-user-id}/media_publish'] }
          : { platform: 'reels', caption: item.title, note: 'Instagram không có bản nháp qua API: đăng tay từ thư mục này, hoặc --mode direct để rk đăng' }
        : { endpoint: 'videos.insert (resumable)', body: shortResource({ caption: item.title, privacy: item.mode === 'direct' ? ((item.privacy ?? 'private') as (typeof PRIVACY)[number]) : 'private', isAigc: item.isAigc }) };
    writeFileSync(join(dir, 'request.json'), JSON.stringify(request, null, 2));
    // posted by hand from this folder: the AI label is the creator's to turn on
    return { state: 'posted', publishId: `outbox-${item.id}`, ...(item.isAigc ? { aiLabel: 'manual' as const } : {}) };
  },
});

export interface TokenStore {
  readonly file: string;
  load(): Token | undefined;
  save(t: Token): void;
}

export const tokenStore = (env: NodeJS.ProcessEnv): TokenStore => {
  const file = env.RK_TIKTOK_TOKEN_FILE ?? join(homedir(), '.rk', 'tiktok-token.json');
  return {
    file,
    load() {
      if (env.RK_TIKTOK_ACCESS_TOKEN) return { accessToken: env.RK_TIKTOK_ACCESS_TOKEN, refreshToken: env.RK_TIKTOK_REFRESH_TOKEN };
      if (!existsSync(file)) return undefined;
      const j = readJson(file) as Json;
      return typeof j.access_token === 'string' ? { accessToken: j.access_token, refreshToken: typeof j.refresh_token === 'string' ? j.refresh_token : undefined } : undefined;
    },
    save(t) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ access_token: t.accessToken, refresh_token: t.refreshToken }, null, 2));
      chmodSync(file, 0o600);
    },
  };
};

/** The live TikTok connector: draft (inbox) upload by default, direct post when the item asks with a privacy level. */
export const tiktokConnector = (client: TikTokClient): Connector => ({
  id: 'tiktok',
  async send(item, video, save) {
    try {
      let publishId = item.publishId;
      if (!publishId) {
        const size = readFileSync(video).length;
        const plan = planChunks(size);
        let body;
        if (item.mode === 'direct') {
          const info = await creatorInfo(client);
          if (!item.privacy || !info.privacyOptions.includes(item.privacy)) return { state: 'failed', error: `privacy ${item.privacy ?? '(trống)'} không nằm trong các lựa chọn của tài khoản: ${info.privacyOptions.join(', ')}`, retryable: false };
          body = directBody({ title: item.title, privacy: item.privacy, isAigc: item.isAigc, disableComment: info.commentDisabled, disableDuet: info.duetDisabled, disableStitch: info.stitchDisabled }, size, plan);
        } else body = inboxBody(size, plan);
        const init = await initPost(client, item.mode, body);
        publishId = init.publishId;
        // keep the publish_id on disk before uploading: a crash after this point never posts twice
        item.publishId = publishId;
        save();
        await uploadChunks(client, init.uploadUrl, video, plan);
      }
      const s = await fetchStatus(client, publishId);
      // is_aigc rides only on a direct post; a draft in the inbox gets its label from the creator in the app
      const aiLabel = item.isAigc ? (item.mode === 'direct' ? ('api' as const) : ('manual' as const)) : undefined;
      const label = aiLabel ? { aiLabel } : {};
      if (s.status === 'FAILED') return { state: 'failed', publishId, error: `TikTok: ${s.failReason ?? 'FAILED'}`, retryable: false };
      if (s.status === 'PUBLISH_COMPLETE') return { state: 'posted', publishId, postIds: [...s.postIds], ...label };
      if (s.status === 'SEND_TO_USER_INBOX') return { state: 'inbox', publishId, ...label };
      return { state: 'sent', publishId, ...label };
    } catch (e) {
      const code = e instanceof TikTokError ? e.code : 'network';
      const retryable = ['rate_limit_exceeded', 'network', 'internal_error'].includes(code) || (e instanceof TikTokError && e.http >= 500);
      return { state: item.publishId ? 'sent' : 'failed', publishId: item.publishId, error: e instanceof Error ? e.message : String(e), retryable };
    }
  },
});

const readToken = (file: string): Json | undefined => (existsSync(file) ? (readJson(file) as Json) : undefined);
const saveToken = (file: string, data: Json): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
  chmodSync(file, 0o600);
};

/** An Instagram client from RK_IG_ACCESS_TOKEN + RK_IG_USER_ID or the token file; throws when there is none. */
export const metaClient = (env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): MetaClient => {
  const file = env.RK_IG_TOKEN_FILE ?? join(homedir(), '.rk', 'instagram-token.json');
  const saved = readToken(file) ?? {};
  const token = env.RK_IG_ACCESS_TOKEN ?? (typeof saved.access_token === 'string' ? saved.access_token : undefined);
  const userId = env.RK_IG_USER_ID ?? (typeof saved.ig_user_id === 'string' ? saved.ig_user_id : undefined);
  if (!token || !userId) throw new Error(`chưa có token Instagram: đặt RK_IG_ACCESS_TOKEN và RK_IG_USER_ID, hoặc ghi ${file} ({ "access_token", "ig_user_id" })`);
  return { base: env.RK_IG_API ?? META_API, upload: env.RK_IG_UPLOAD ?? META_UPLOAD, version: env.RK_IG_VERSION ?? META_VERSION, token, userId, fetch: fetchImpl };
};

/** A YouTube client from RK_YT_ACCESS_TOKEN or the token file (rewritten after a refresh); throws when there is none. */
export const youtubeClient = (env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): YouTubeClient => {
  const file = env.RK_YT_TOKEN_FILE ?? join(homedir(), '.rk', 'youtube-token.json');
  const saved = readToken(file) ?? {};
  const access = env.RK_YT_ACCESS_TOKEN ?? (typeof saved.access_token === 'string' ? saved.access_token : undefined);
  if (!access) throw new Error(`chưa có token YouTube: đặt RK_YT_ACCESS_TOKEN hoặc ghi ${file}`);
  const refreshToken = env.RK_YT_REFRESH_TOKEN ?? (typeof saved.refresh_token === 'string' ? saved.refresh_token : undefined);
  return {
    upload: env.RK_YT_UPLOAD ?? YT_UPLOAD,
    api: env.RK_YT_API ?? YT_API,
    tokenUrl: env.RK_YT_OAUTH ?? GOOGLE_TOKEN,
    token: { accessToken: access, ...(refreshToken ? { refreshToken } : {}) },
    clientId: env.RK_YT_CLIENT_ID,
    clientSecret: env.RK_YT_CLIENT_SECRET,
    onToken: (t) => saveToken(file, { access_token: t.accessToken, refresh_token: t.refreshToken }),
    fetch: fetchImpl,
  };
};

const metaRetryable = (e: unknown): boolean => !(e instanceof MetaError) || e.transient || e.http >= 500 || (e.code === 9 && e.subcode === 2207042) || e.code === 4 || e.code === 17;

/** Instagram Reels: container, upload, status, publish; a later run follows the container up. */
export const instagramConnector = (client: MetaClient): Connector => ({
  id: 'instagram',
  async send(item, video, save) {
    try {
      let containerId = item.publishId;
      if (!containerId) {
        const size = statSync(video).size;
        if (size > MAX_REEL_BYTES) return { state: 'failed', error: `video ${Math.round(size / 1048576)} MB: Reels qua API tối đa 300 MB`, retryable: false };
        const quota = await publishingQuota(client).catch(() => undefined);
        if (quota && quota.used >= quota.total) return { state: 'failed', error: `tài khoản đã đăng ${quota.used}/${quota.total} bài qua API trong 24 giờ: thử lại sau`, retryable: true };
        const container = await createReelContainer(client, { caption: item.title, isAigc: item.isAigc });
        containerId = container.id;
        // keep the container before uploading: a crash after this point never makes a second post
        item.publishId = containerId;
        if (container.aiLabel) item.aiLabel = container.aiLabel;
        save();
        await uploadReel(client, container.uri, video);
      }
      let status = await containerStatus(client, containerId);
      const size = statSync(video).size;
      if (status.code === 'IN_PROGRESS' && status.transferred !== undefined && status.transferred < size) {
        // the upload stopped part way: send the rest
        await uploadReel(client, `${client.upload}/ig-api-upload/${client.version}/${containerId}`, video, status.transferred);
        status = await containerStatus(client, containerId);
      }
      const label = item.isAigc ? { aiLabel: item.aiLabel ?? ('api' as const) } : {};
      if (status.code === 'FINISHED') {
        const mediaId = await publishContainer(client, containerId);
        const url = await permalinkOf(client, mediaId).catch(() => undefined);
        return { state: 'posted', publishId: containerId, postIds: [mediaId], ...(url ? { url } : {}), ...label };
      }
      if (status.code === 'PUBLISHED') return { state: 'posted', publishId: containerId, ...label, note: 'container đã được đăng từ trước (lần chạy trước dừng sau khi đăng): rk metrics link <bài> <link Reel> để theo dõi số liệu' };
      if (status.code === 'IN_PROGRESS') return { state: 'sent', publishId: containerId, ...label, note: 'Instagram đang xử lý video: chạy lại rk publish run sau khoảng 1 phút' };
      if (status.code === 'EXPIRED') return { state: 'failed', publishId: containerId, error: 'container hết hạn (24 giờ) trước khi đăng: thêm lại bài bằng rk publish add', retryable: false };
      return { state: 'failed', publishId: containerId, error: `Instagram: ${status.code}${status.status ? ` (${status.status})` : ''}`, retryable: false };
    } catch (e) {
      return { state: item.publishId ? 'sent' : 'failed', publishId: item.publishId, error: e instanceof Error ? e.message : String(e), retryable: metaRetryable(e) };
    }
  },
});

/** YouTube Shorts: one resumable upload; a later run resumes the same session, so the video is never uploaded twice. */
export const youtubeConnector = (client: YouTubeClient): Connector => ({
  id: 'youtube',
  async send(item, video, save) {
    try {
      if (item.postIds?.length) return { state: 'posted', postIds: item.postIds };
      const resource = shortResource({ caption: item.title, privacy: item.mode === 'direct' ? (item.privacy as (typeof PRIVACY)[number]) : 'private', isAigc: item.isAigc });
      const size = statSync(video).size;
      const fresh = !item.uploadSession;
      if (fresh) {
        item.uploadSession = await startUpload(client, resource, size);
        save();
      }
      let done;
      try {
        done = await sendVideo(client, item.uploadSession as string, video, 'video/mp4', !fresh);
      } catch (e) {
        if (!(e instanceof YouTubeError && e.reason === 'session_expired')) throw e;
        item.uploadSession = await startUpload(client, resource, size);
        save();
        done = await sendVideo(client, item.uploadSession, video);
      }
      const id = String(done.id ?? '');
      if (!id) return { state: 'failed', error: 'YouTube không trả id video', retryable: false };
      item.uploadSession = undefined;
      return { state: 'posted', publishId: `youtube-${id}`, postIds: [id], url: `https://youtube.com/shorts/${id}`, ...(item.isAigc ? { aiLabel: 'api' as const } : {}), ...(item.mode === 'direct' ? {} : { note: 'đã tải lên ở chế độ private: mở YouTube Studio để công khai' }) };
    } catch (e) {
      const reason = e instanceof YouTubeError ? e.reason : 'network';
      const retryable = ['network', 'quotaExceeded', 'uploadLimitExceeded', 'rateLimitExceeded', 'backendError', 'upload_incomplete'].includes(reason) || (e instanceof YouTubeError && e.http >= 500);
      return { state: item.uploadSession ? 'sent' : 'failed', error: e instanceof Error ? e.message : String(e), retryable };
    }
  },
});

/** Posts with AI clips whose label is a reminder nobody has confirmed yet. */
export const aiPending = (items: readonly QueueItem[]): QueueItem[] => items.filter((i) => i.isAigc && i.aiLabel === 'manual' && !i.aiConfirmedAt && (i.state === 'posted' || i.state === 'inbox'));

/** The creator turned the AI label on by hand: rk publish confirm <id> --ai-label. */
export const confirmAiLabel = (work: string, id: string, now = new Date()): { ok: boolean; problems: string[] } => {
  const items = readQueue(work);
  const item = items.find((i) => i.id === id);
  if (!item) return { ok: false, problems: [`không có bài ${id} trong hàng đợi`] };
  if (!item.isAigc) return { ok: false, problems: [`${id} không có clip AI: không cần nhãn`] };
  if (item.aiLabel === 'api') return { ok: false, problems: [`${id} đã có nhãn AI qua API của nền tảng`] };
  item.aiConfirmedAt = now.toISOString();
  item.history.push({ at: item.aiConfirmedAt, event: 'ai label confirmed by the creator' });
  writeQueue(work, items);
  return { ok: true, problems: [] };
};

export interface RunResult {
  readonly ran: readonly { id: string; state: State; error?: string; connector: string; note?: string; url?: string }[];
  readonly waiting: number;
}

/** Sends what is due (or follows up what was sent), one item at a time, and writes the queue after each. */
export const runQueue = async (work: string, connectorFor: (item: QueueItem) => Connector, now = new Date()): Promise<RunResult> => {
  const items = readQueue(work);
  const ran: RunResult['ran'][number][] = [];
  for (const item of items) {
    const due = new Date(item.at).getTime() <= now.getTime();
    const followUp = item.state === 'sent';
    const retry = item.state === 'failed' && item.attempts < 3 && item.lastError?.startsWith('retry:');
    if (!(followUp || retry || (item.state === 'queued' && due))) continue;
    const videos = readdirSync(item.folder).filter((f) => f.endsWith('.mp4'));
    const connector = connectorFor(item);
    item.attempts += item.state === 'sent' ? 0 : 1;
    const out = await connector.send(item, join(item.folder, videos[0] as string), () => writeQueue(work, items));
    item.state = out.state;
    item.connector = connector.id;
    if (out.publishId) item.publishId = out.publishId;
    if (out.postIds?.length) item.postIds = out.postIds;
    if (out.url) item.url = out.url;
    if (out.aiLabel) item.aiLabel = out.aiLabel;
    item.lastError = out.error ? `${out.retryable ? 'retry: ' : ''}${out.error}` : undefined;
    item.history.push({ at: now.toISOString(), event: `${connector.id}: ${out.state}${out.error ? ` (${out.error})` : ''}` });
    writeQueue(work, items);
    ran.push({ id: item.id, state: out.state, error: out.error, connector: connector.id, ...(out.note ? { note: out.note } : {}), ...(out.url ? { url: out.url } : {}) });
  }
  return { ran, waiting: items.filter((i) => i.state === 'queued' && new Date(i.at).getTime() > now.getTime()).length };
};

/** A TikTok client from the token in the environment or the token file; throws when there is none. */
export const tiktokClient = (env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): TikTokClient => {
  const store = tokenStore(env);
  const token = store.load();
  if (!token) throw new Error(`chưa có token TikTok: đặt RK_TIKTOK_ACCESS_TOKEN hoặc ghi ${store.file}`);
  return { base: env.RK_TIKTOK_API ?? TIKTOK_API, token, onToken: (t) => store.save(t), clientKey: env.RK_TIKTOK_CLIENT_KEY, clientSecret: env.RK_TIKTOK_CLIENT_SECRET, fetch: fetchImpl };
};

/** Picks the connector: the outbox unless --live; Reels go out live only as --mode direct (no drafts in the API). */
export const connectorChooser = (work: string, live: boolean, env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): ((item: QueueItem) => Connector) => {
  const outbox = outboxConnector(work);
  if (!live) return () => outbox;
  let tiktok: TikTokClient | undefined;
  let meta: MetaClient | undefined;
  let youtube: YouTubeClient | undefined;
  return (item) => {
    if (item.platform === 'tiktok') return tiktokConnector((tiktok ??= tiktokClient(env, fetchImpl)));
    if (item.platform === 'reels' && item.mode === 'direct') return instagramConnector((meta ??= metaClient(env, fetchImpl)));
    if (item.platform === 'shorts') return youtubeConnector((youtube ??= youtubeClient(env, fetchImpl)));
    return outbox;
  };
};
