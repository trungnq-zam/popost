/**
 * Instagram Reels through the Instagram Platform (Facebook Login for Business, read 2026-12-24, API v27.0): the only
 * route that takes a local file is the resumable upload, so a Reel goes out in four steps:
 *
 *   1. POST /{ig-user-id}/media  { media_type: REELS, upload_type: resumable, caption, is_ai_generated }  → { id, uri }
 *   2. POST https://rupload.facebook.com/ig-api-upload/{version}/{container-id}  (Authorization: OAuth <token>,
 *      offset, file_size; the bytes as the body)                                                         → { success }
 *   3. GET /{container-id}?fields=status_code,status,video_status  until FINISHED (Meta: once a minute, at most 5)
 *   4. POST /{ig-user-id}/media_publish  { creation_id }                                                 → { id }
 *
 * Containers expire after 24 hours. An account may publish 50 posts through the API in 24 hours
 * (content_publishing_limit reports the count). Reels: MP4 or MOV, 3 s to 15 min, at most 300 MB.
 * `is_ai_generated` is documented for Reel containers; the resumable list of parameters does not name it, so when the
 * API refuses it the container is made again without it and the AI label becomes a reminder to set by hand.
 * Permissions: instagram_basic, instagram_content_publish, pages_read_engagement (and instagram_manage_insights for
 * rk metrics). Instagram has no drafts through the API: a post that should not go out yet stays in the outbox.
 */
import { open, stat } from 'node:fs/promises';

export const META_API = 'https://graph.facebook.com';
export const META_UPLOAD = 'https://rupload.facebook.com';
export const META_VERSION = 'v27.0';
export const MAX_REEL_BYTES = 300 * 1024 * 1024;

export class MetaError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly http: number,
    readonly subcode?: number,
    readonly transient = false,
    readonly traceId?: string,
  ) {
    super(`${code}${subcode ? `/${subcode}` : ''}: ${message}`);
  }
}

export interface MetaClient {
  readonly base: string;
  readonly upload: string;
  readonly version: string;
  readonly token: string;
  /** the Instagram professional account's id */
  readonly userId: string;
  readonly fetch?: typeof fetch;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

const errorOf = (json: Json, http: number): MetaError => {
  const e = isObj(json.error) ? json.error : {};
  return new MetaError(Number(e.code) || http, String(e.error_user_msg ?? e.message ?? `HTTP ${http}`), http, typeof e.error_subcode === 'number' ? e.error_subcode : undefined, e.is_transient === true, typeof e.fbtrace_id === 'string' ? e.fbtrace_id : undefined);
};

const graph = async (c: MetaClient, method: 'GET' | 'POST', path: string, body?: Json): Promise<Json> => {
  const f = c.fetch ?? fetch;
  const res = await f(`${c.base}/${c.version}${path}`, {
    method,
    headers: { Authorization: `Bearer ${c.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok || isObj(json.error)) throw errorOf(json, res.status);
  return json;
};

/** How many posts the account published through the API in the last 24 hours, out of how many. */
export const publishingQuota = async (c: MetaClient): Promise<{ used: number; total: number } | undefined> => {
  const d = await graph(c, 'GET', `/${c.userId}/content_publishing_limit?fields=quota_usage,config`);
  const row = Array.isArray(d.data) ? d.data.find(isObj) : undefined;
  if (!row) return undefined;
  return { used: Number(row.quota_usage) || 0, total: isObj(row.config) ? Number(row.config.quota_total) || 50 : 50 };
};

export interface ReelPost {
  readonly caption: string;
  readonly isAigc: boolean;
  /** the frame used as cover, in milliseconds */
  readonly thumbOffsetMs?: number;
}

/** The body that creates a resumable Reel container. */
export const reelContainerBody = (p: ReelPost, withAiLabel = true): Json => ({
  media_type: 'REELS',
  upload_type: 'resumable',
  caption: p.caption,
  ...(p.thumbOffsetMs !== undefined ? { thumb_offset: Math.round(p.thumbOffsetMs) } : {}),
  ...(p.isAigc && withAiLabel ? { is_ai_generated: true } : {}),
});

/** Creates the container; when the API refuses is_ai_generated, makes it without and says the label is manual. */
export const createReelContainer = async (c: MetaClient, p: ReelPost): Promise<{ id: string; uri: string; aiLabel?: 'api' | 'manual' }> => {
  let d: Json;
  let aiLabel: 'api' | 'manual' | undefined = p.isAigc ? 'api' : undefined;
  try {
    d = await graph(c, 'POST', `/${c.userId}/media`, reelContainerBody(p));
  } catch (e) {
    if (!(p.isAigc && e instanceof MetaError && e.code === 100 && /is_ai_generated/i.test(e.message))) throw e;
    d = await graph(c, 'POST', `/${c.userId}/media`, reelContainerBody(p, false));
    aiLabel = 'manual';
  }
  if (typeof d.id !== 'string') throw new MetaError(0, 'the container was not created (no id)', 200);
  const uri = typeof d.uri === 'string' ? d.uri : `${c.upload}/ig-api-upload/${c.version}/${d.id}`;
  return { id: d.id, uri, ...(aiLabel ? { aiLabel } : {}) };
};

/** Sends the bytes from `offset` on (0 for a new upload, bytes_transferred to resume). */
export const uploadReel = async (c: MetaClient, uri: string, file: string, offset = 0): Promise<void> => {
  const f = c.fetch ?? fetch;
  const size = (await stat(file)).size;
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(size - offset);
    await fh.read(buf, 0, buf.length, offset);
    const res = await f(uri, { method: 'POST', headers: { Authorization: `OAuth ${c.token}`, offset: String(offset), file_size: String(size) }, body: buf });
    const json = (await res.json().catch(() => ({}))) as Json;
    if (res.ok && json.success === true) return;
    const dbg = isObj(json.debug_info) ? json.debug_info : {};
    if (isObj(json.error)) throw errorOf(json, res.status);
    throw new MetaError(res.status, `upload: ${String(dbg.message ?? dbg.type ?? res.statusText)}`, res.status, undefined, dbg.retriable === true || res.status >= 500);
  } finally {
    await fh.close();
  }
};

export interface ContainerStatus {
  /** EXPIRED, ERROR, FINISHED, IN_PROGRESS, PUBLISHED */
  readonly code: string;
  readonly status?: string;
  /** bytes the upload host has, when the upload is under way */
  readonly transferred?: number;
}

export const containerStatus = async (c: MetaClient, id: string): Promise<ContainerStatus> => {
  const d = await graph(c, 'GET', `/${id}?fields=status_code,status,video_status`);
  const phase = isObj(d.video_status) && isObj(d.video_status.uploading_phase) ? d.video_status.uploading_phase : {};
  return {
    code: String(d.status_code ?? 'unknown'),
    ...(typeof d.status === 'string' ? { status: d.status } : {}),
    ...(typeof phase.bytes_transferred === 'number' ? { transferred: phase.bytes_transferred } : {}),
  };
};

export const publishContainer = async (c: MetaClient, id: string): Promise<string> => {
  const d = await graph(c, 'POST', `/${c.userId}/media_publish`, { creation_id: id });
  if (typeof d.id !== 'string') throw new MetaError(0, 'media_publish returned no id', 200);
  return d.id;
};

export const permalinkOf = async (c: MetaClient, mediaId: string): Promise<string | undefined> => {
  const d = await graph(c, 'GET', `/${mediaId}?fields=permalink,shortcode`);
  return typeof d.permalink === 'string' ? d.permalink : undefined;
};

export interface ReelStats {
  readonly views?: number;
  readonly likes?: number;
  readonly comments?: number;
  readonly shares?: number;
  readonly saved?: number;
}

/** The Reel's insights (instagram_manage_insights); a metric Meta has no value for is left out. Data may lag 48 hours. */
export const reelInsights = async (c: MetaClient, mediaId: string): Promise<ReelStats> => {
  const d = await graph(c, 'GET', `/${mediaId}/insights?metric=views,likes,comments,shares,saved`);
  const out: Record<string, number> = {};
  for (const row of Array.isArray(d.data) ? d.data.filter(isObj) : []) {
    const v = Array.isArray(row.values) && isObj(row.values[0]) ? row.values[0].value : undefined;
    if (typeof row.name === 'string' && typeof v === 'number') out[row.name] = v;
  }
  return out;
};

/** followers_count of the account (a field of the IG User node). */
export const followersCount = async (c: MetaClient): Promise<number | undefined> => {
  const d = await graph(c, 'GET', `/${c.userId}?fields=followers_count`);
  return typeof d.followers_count === 'number' ? d.followers_count : undefined;
};
