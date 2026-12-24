/**
 * TikTok Content Posting API (developers.tiktok.com, read 2026-12-24): creator info, direct post or inbox (draft)
 * upload with FILE_UPLOAD, the chunked media transfer, and the status fetch; token refresh. Everything here follows the
 * documented contract; the base URL can point at a stand-in server for tests (RK_TIKTOK_API).
 *
 * - An app that has not passed the Content Posting API audit can only post privately (`SELF_ONLY`): the default mode here
 *   is the inbox upload, which leaves the post as a draft the creator finishes in the TikTok app.
 * - Errors come in `error.code`; some arrive with HTTP 200 (`spam_risk_too_many_posts` in creator info), so the code is
 *   always checked, never the HTTP status alone.
 */
import { open, stat } from 'node:fs/promises';

export const TIKTOK_API = 'https://open.tiktokapis.com';
const MB = 1024 * 1024;
/** Documented: chunks of at least 5 MB and at most 64 MB; the last may be up to 128 MB; at most 1000 chunks. */
export const MIN_CHUNK = 5 * MB;
export const MAX_CHUNK = 64 * MB;
const DEFAULT_CHUNK = 10_000_000;

export interface ChunkPlan {
  readonly chunkSize: number;
  readonly count: number;
  /** [first byte, last byte] of each chunk; the last carries the trailing bytes */
  readonly ranges: readonly (readonly [number, number])[];
}

/** How a file of `size` bytes is sent: whole up to 64 MB, else 10,000,000-byte chunks with the rest on the last. */
export const planChunks = (size: number, chunk = DEFAULT_CHUNK): ChunkPlan => {
  if (size <= 0) throw new Error('empty video');
  if (size <= MAX_CHUNK) return { chunkSize: size, count: 1, ranges: [[0, size - 1]] };
  const chunkSize = Math.min(Math.max(chunk, MIN_CHUNK), MAX_CHUNK);
  const count = Math.floor(size / chunkSize);
  if (count > 1000) throw new Error(`a ${size}-byte video needs more than 1000 chunks of ${chunkSize} bytes`);
  const ranges = Array.from({ length: count }, (_, i): [number, number] => [i * chunkSize, i === count - 1 ? size - 1 : (i + 1) * chunkSize - 1]);
  return { chunkSize, count, ranges };
};

export class TikTokError extends Error {
  constructor(readonly code: string, message: string, readonly http: number, readonly logId?: string) {
    super(`${code}: ${message}`);
  }
}

export interface Token {
  accessToken: string;
  refreshToken?: string;
}

export interface TikTokClient {
  readonly base: string;
  readonly token: Token;
  /** called after a refresh with the new token (the old refresh token stops working at once) */
  readonly onToken?: (t: Token) => void;
  readonly clientKey?: string;
  readonly clientSecret?: string;
  readonly fetch?: typeof fetch;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * JSON.parse with every integer of 16 digits or more kept as a string: TikTok's post ids are int64
 * (publicaly_available_post_id, about 7.3e18), beyond what a JavaScript number holds exactly (2^53).
 */
export const parseBigJson = (text: string): unknown => JSON.parse(text.replace(/([:[,]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"'));

const call = async (c: TikTokClient, path: string, body?: unknown, retried = false, method: 'POST' | 'GET' = 'POST'): Promise<Json> => {
  const f = c.fetch ?? fetch;
  const res = await f(`${c.base}${path}`, {
    method,
    headers: method === 'GET' ? { Authorization: `Bearer ${c.token.accessToken}` } : { Authorization: `Bearer ${c.token.accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
    body: method === 'GET' || body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Json = {};
  try {
    json = (text ? parseBigJson(text) : {}) as Json;
  } catch {
    json = {};
  }
  const err = isObj(json.error) ? json.error : {};
  const code = typeof err.code === 'string' ? err.code : res.ok ? 'ok' : `http_${res.status}`;
  if (code === 'access_token_invalid' && !retried && c.token.refreshToken && c.clientKey && c.clientSecret) {
    await refresh(c);
    return call(c, path, body, true, method);
  }
  if (code !== 'ok') throw new TikTokError(code, String(err.message ?? res.statusText), res.status, typeof err.log_id === 'string' ? err.log_id : undefined);
  return isObj(json.data) ? json.data : {};
};

/** POST /v2/oauth/token/ with grant_type=refresh_token (form-encoded); the new refresh token replaces the old one. */
export const refresh = async (c: TikTokClient): Promise<Token> => {
  const f = c.fetch ?? fetch;
  const res = await f(`${c.base}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: c.clientKey ?? '', client_secret: c.clientSecret ?? '', grant_type: 'refresh_token', refresh_token: c.token.refreshToken ?? '' }).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as Json;
  if (typeof json.access_token !== 'string') throw new TikTokError(String(json.error ?? `http_${res.status}`), String(json.error_description ?? 'token refresh failed'), res.status);
  c.token.accessToken = json.access_token;
  if (typeof json.refresh_token === 'string') c.token.refreshToken = json.refresh_token;
  c.onToken?.({ ...c.token });
  return c.token;
};

export interface CreatorInfo {
  readonly username?: string;
  readonly privacyOptions: readonly string[];
  readonly maxSeconds?: number;
  readonly commentDisabled?: boolean;
  readonly duetDisabled?: boolean;
  readonly stitchDisabled?: boolean;
}

export const creatorInfo = async (c: TikTokClient): Promise<CreatorInfo> => {
  const d = await call(c, '/v2/post/publish/creator_info/query/');
  return {
    username: typeof d.creator_username === 'string' ? d.creator_username : undefined,
    privacyOptions: Array.isArray(d.privacy_level_options) ? d.privacy_level_options.map(String) : [],
    maxSeconds: typeof d.max_video_post_duration_sec === 'number' ? d.max_video_post_duration_sec : undefined,
    commentDisabled: d.comment_disabled === true,
    duetDisabled: d.duet_disabled === true,
    stitchDisabled: d.stitch_disabled === true,
  };
};

export interface PostInfo {
  readonly title: string;
  readonly privacy: string;
  readonly isAigc: boolean;
  readonly coverMs?: number;
  readonly disableComment?: boolean;
  readonly disableDuet?: boolean;
  readonly disableStitch?: boolean;
}

/** The body of a direct post init: post_info (with the two required brand toggles) and source_info for FILE_UPLOAD. */
export const directBody = (p: PostInfo, size: number, plan: ChunkPlan): Json => ({
  post_info: {
    title: p.title,
    privacy_level: p.privacy,
    disable_duet: p.disableDuet ?? false,
    disable_comment: p.disableComment ?? false,
    disable_stitch: p.disableStitch ?? false,
    ...(p.coverMs !== undefined ? { video_cover_timestamp_ms: Math.round(p.coverMs) } : {}),
    brand_content_toggle: false,
    brand_organic_toggle: false,
    is_aigc: p.isAigc,
  },
  source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: plan.chunkSize, total_chunk_count: plan.count },
});

export const inboxBody = (size: number, plan: ChunkPlan): Json => ({
  source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: plan.chunkSize, total_chunk_count: plan.count },
});

export const initPost = async (c: TikTokClient, mode: 'draft' | 'direct', body: Json): Promise<{ publishId: string; uploadUrl: string }> => {
  const d = await call(c, mode === 'direct' ? '/v2/post/publish/video/init/' : '/v2/post/publish/inbox/video/init/', body);
  if (typeof d.publish_id !== 'string' || typeof d.upload_url !== 'string') throw new TikTokError('bad_response', 'init returned no publish_id or upload_url', 200);
  return { publishId: d.publish_id, uploadUrl: d.upload_url };
};

/** PUT every chunk to upload_url in order (Content-Range bytes a-b/total); 206 = more to come, 201 = all received. */
export const uploadChunks = async (c: TikTokClient, uploadUrl: string, file: string, plan: ChunkPlan, contentType = 'video/mp4'): Promise<void> => {
  const f = c.fetch ?? fetch;
  const size = (await stat(file)).size;
  const fh = await open(file, 'r');
  try {
    for (const [i, [a, b]] of plan.ranges.entries()) {
      const buf = Buffer.alloc(b - a + 1);
      await fh.read(buf, 0, buf.length, a);
      let res: Response | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        res = await f(uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType, 'Content-Length': String(buf.length), 'Content-Range': `bytes ${a}-${b}/${size}` }, body: buf });
        if (res.status < 500) break; // 5xx: send the chunk again
      }
      const last = i === plan.ranges.length - 1;
      const status = res?.status ?? 0;
      if (status === 403) throw new TikTokError('upload_url_expired', 'the upload URL expired (valid 1 hour): init again', 403);
      if (last ? status !== 201 && status !== 206 : status !== 206) throw new TikTokError(`upload_http_${status}`, `chunk ${i + 1}/${plan.count} (${a}-${b}) was not accepted`, status);
    }
  } finally {
    await fh.close();
  }
};

export interface PostStatus {
  readonly status: string;
  readonly failReason?: string;
  readonly postIds: readonly string[];
  readonly uploadedBytes?: number;
}

export const fetchStatus = async (c: TikTokClient, publishId: string): Promise<PostStatus> => {
  const d = await call(c, '/v2/post/publish/status/fetch/', { publish_id: publishId });
  return {
    status: String(d.status ?? 'unknown'),
    failReason: typeof d.fail_reason === 'string' ? d.fail_reason : undefined,
    // spelled so by the API, and a list
    postIds: Array.isArray(d.publicaly_available_post_id) ? d.publicaly_available_post_id.map(String) : [],
    uploadedBytes: typeof d.uploaded_bytes === 'number' ? d.uploaded_bytes : undefined,
  };
};

/** Statuses after which nothing more happens on TikTok's side for this publish_id. */
export const isSettled = (s: string): boolean => ['PUBLISH_COMPLETE', 'FAILED', 'SEND_TO_USER_INBOX'].includes(s);

export interface VideoStats {
  readonly id: string;
  readonly createTime?: number;
  readonly views?: number;
  readonly likes?: number;
  readonly comments?: number;
  readonly shares?: number;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);

/** Display API (read 2026-12-24): the numbers of the creator's own videos, and the account's follower count. */
export const VIDEO_QUERY = '/v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count';
export const USER_INFO = '/v2/user/info/?fields=follower_count,video_count';
/** documented: at most 20 video ids in one query */
export const MAX_VIDEO_IDS = 20;

/** POST /v2/video/query/ with filters.video_ids, 20 at a time (scope video.list); ids TikTok does not return are left out. */
export const queryVideos = async (c: TikTokClient, ids: readonly string[]): Promise<VideoStats[]> => {
  const out: VideoStats[] = [];
  for (let i = 0; i < ids.length; i += MAX_VIDEO_IDS) {
    const d = await call(c, VIDEO_QUERY, { filters: { video_ids: ids.slice(i, i + MAX_VIDEO_IDS) } });
    for (const v of (Array.isArray(d.videos) ? d.videos : []).filter(isObj)) {
      out.push({ id: String(v.id), createTime: num(v.create_time), views: num(v.view_count), likes: num(v.like_count), comments: num(v.comment_count), shares: num(v.share_count) });
    }
  }
  return out;
};

/** GET /v2/user/info/ (scope user.info.stats). */
export const followerCount = async (c: TikTokClient): Promise<number | undefined> => {
  const d = await call(c, USER_INFO, undefined, false, 'GET');
  const user = isObj(d.user) ? d.user : d;
  return num(user.follower_count);
};
