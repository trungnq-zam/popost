/**
 * `rk publish` (P2-1, P2-4): a local queue of posts, each one an export folder of `rk export` with a time to go out.
 *
 *   rk publish add <export/tiktok> [--at ISO] [--mode draft|direct] [--privacy LEVEL]
 *   rk publish list
 *   rk publish run [--live]        posts what is due; without --live nothing leaves the machine (the outbox connector)
 *
 * The queue lives in <work>/publish/queue.json. A post is never sent twice: once TikTok returned a publish_id, a later run
 * only asks for its status. Only TikTok has a live connector so far; Reels and Shorts go to the outbox.
 * Tokens: RK_TIKTOK_ACCESS_TOKEN, or a token file (RK_TIKTOK_TOKEN_FILE, default ~/.rk/tiktok-token.json) that a
 * refresh rewrites (with RK_TIKTOK_CLIENT_KEY and RK_TIKTOK_CLIENT_SECRET); none of it is ever printed or committed.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { todosLeft } from './draft';
import { creatorInfo, directBody, fetchStatus, inboxBody, initPost, planChunks, TIKTOK_API, TikTokError, uploadChunks, type TikTokClient, type Token } from './tiktok';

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
  if (mode === 'direct' && !o.privacy) problems.push('đăng thẳng (--mode direct) cần --privacy: người đăng phải tự chọn quyền riêng tư (PUBLIC_TO_EVERYONE, MUTUAL_FOLLOW_FRIENDS, FOLLOWER_OF_CREATOR, SELF_ONLY)');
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
      : { platform: item.platform, caption: item.title, note: 'chưa có bộ kết nối trực tiếp cho nền tảng này: đăng tay từ thư mục này' };
    writeFileSync(join(dir, 'request.json'), JSON.stringify(request, null, 2));
    return { state: 'posted', publishId: `outbox-${item.id}` };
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
      if (s.status === 'FAILED') return { state: 'failed', publishId, error: `TikTok: ${s.failReason ?? 'FAILED'}`, retryable: false };
      if (s.status === 'PUBLISH_COMPLETE') return { state: 'posted', publishId, postIds: [...s.postIds] };
      if (s.status === 'SEND_TO_USER_INBOX') return { state: 'inbox', publishId };
      return { state: 'sent', publishId };
    } catch (e) {
      const code = e instanceof TikTokError ? e.code : 'network';
      const retryable = ['rate_limit_exceeded', 'network', 'internal_error'].includes(code) || (e instanceof TikTokError && e.http >= 500);
      return { state: item.publishId ? 'sent' : 'failed', publishId: item.publishId, error: e instanceof Error ? e.message : String(e), retryable };
    }
  },
});

export interface RunResult {
  readonly ran: readonly { id: string; state: State; error?: string; connector: string }[];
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
    item.lastError = out.error ? `${out.retryable ? 'retry: ' : ''}${out.error}` : undefined;
    item.history.push({ at: now.toISOString(), event: `${connector.id}: ${out.state}${out.error ? ` (${out.error})` : ''}` });
    writeQueue(work, items);
    ran.push({ id: item.id, state: out.state, error: out.error, connector: connector.id });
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

/** Picks the connector: the outbox unless --live, and only TikTok has a live one. */
export const connectorChooser = (work: string, live: boolean, env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): ((item: QueueItem) => Connector) => {
  const outbox = outboxConnector(work);
  if (!live) return () => outbox;
  let client: TikTokClient | undefined;
  return (item) => {
    if (item.platform !== 'tiktok') return outbox;
    client ??= tiktokClient(env, fetchImpl);
    return tiktokConnector(client);
  };
};
