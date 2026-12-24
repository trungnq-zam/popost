/**
 * YouTube Shorts through the YouTube Data API v3 (read 2026-12-24): videos.insert with the resumable upload protocol.
 *
 *   1. POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status
 *      (X-Upload-Content-Length, X-Upload-Content-Type; the video resource as JSON)    → 200, Location: <session>
 *   2. PUT <session> with the bytes                                                     → 201 Created, the video
 *   on a lost connection or 500/502/503/504: PUT <session> with Content-Range: bytes * /TOTAL → 308 and
 *   Range: bytes=0-N, then send from N + 1 (exponential backoff); 404 means the session expired: start again.
 *
 * There is no Shorts field: a vertical video goes out as a Short. `status.containsSyntheticMedia` (added 30 Oct 2024)
 * declares realistic altered or synthetic content. Since 2 Nov 2026 videos from unverified API projects are no longer
 * restricted to private. videos.insert costs 1 unit in its own bucket (100 uploads a day by default); videos.list and
 * channels.list 1 unit each. Scopes: youtube.upload, youtube.readonly (for rk metrics).
 * Tokens: access token, refreshed at oauth2.googleapis.com/token (form-encoded); the refresh token is kept unless a
 * new one comes back.
 */
import { readFileSync } from 'node:fs';
import type { Token } from './tiktok';

export const YT_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
export const YT_API = 'https://www.googleapis.com/youtube/v3';
export const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
export const PRIVACY = ['public', 'unlisted', 'private'] as const;

export class YouTubeError extends Error {
  constructor(readonly reason: string, message: string, readonly http: number) {
    super(`${reason}: ${message}`);
  }
}

export interface YouTubeClient {
  readonly upload: string;
  readonly api: string;
  readonly tokenUrl: string;
  readonly token: Token;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly onToken?: (t: Token) => void;
  readonly fetch?: typeof fetch;
  /** the first wait before retrying a failed chunk (doubles each time); tests set 0 */
  readonly backoffMs?: number;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

const errorOf = async (res: Response): Promise<YouTubeError> => {
  const json = (await res.json().catch(() => ({}))) as Json;
  const e = isObj(json.error) ? json.error : {};
  const reason = Array.isArray(e.errors) && isObj(e.errors[0]) && typeof e.errors[0].reason === 'string' ? e.errors[0].reason : typeof e.status === 'string' ? e.status : `http_${res.status}`;
  return new YouTubeError(reason, String(e.message ?? res.statusText), res.status);
};

export const refreshGoogle = async (c: YouTubeClient): Promise<Token> => {
  const f = c.fetch ?? fetch;
  const res = await f(c.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.clientId ?? '', client_secret: c.clientSecret ?? '', grant_type: 'refresh_token', refresh_token: c.token.refreshToken ?? '' }).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as Json;
  if (typeof json.access_token !== 'string') throw new YouTubeError(String(json.error ?? `http_${res.status}`), String(json.error_description ?? 'token refresh failed'), res.status);
  c.token.accessToken = json.access_token;
  if (typeof json.refresh_token === 'string') c.token.refreshToken = json.refresh_token;
  c.onToken?.({ ...c.token });
  return c.token;
};

/** A request with the access token; one refresh and one retry on 401. */
const authed = async (c: YouTubeClient, url: string, init: RequestInit, retried = false): Promise<Response> => {
  const f = c.fetch ?? fetch;
  const res = await f(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${c.token.accessToken}` } });
  if (res.status === 401 && !retried && c.token.refreshToken && c.clientId) {
    await refreshGoogle(c);
    return authed(c, url, init, true);
  }
  return res;
};

export interface ShortPost {
  /** the caption of rk publish: title, description and hashtags, separated by blank lines */
  readonly caption: string;
  readonly privacy: (typeof PRIVACY)[number];
  readonly isAigc: boolean;
}

const clean = (s: string): string => s.replace(/[<>]/g, '');

/** The video resource: title (100 characters), description (5,000), tags (500 in all), status with the AI flag. */
export const shortResource = (p: ShortPost): Json => {
  const [first = '', ...rest] = p.caption.split(/\n{2,}/);
  const title = clean(first.replace(/\s+/g, ' ').trim()).slice(0, 100) || 'Short';
  const description = clean(rest.join('\n\n')).slice(0, 5000);
  const tags: string[] = [];
  let used = 0;
  for (const t of [...new Set([...p.caption.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1] as string))]) {
    const cost = t.length + (tags.length ? 1 : 0);
    if (t.length < 2 || used + cost > 500) continue;
    tags.push(t);
    used += cost;
  }
  return {
    snippet: { title, description, ...(tags.length ? { tags } : {}), categoryId: '22' },
    status: { privacyStatus: p.privacy, selfDeclaredMadeForKids: false, containsSyntheticMedia: p.isAigc },
  };
};

/** Starts an upload session; returns its URL (the Location header). */
export const startUpload = async (c: YouTubeClient, resource: Json, size: number, contentType = 'video/mp4'): Promise<string> => {
  const res = await authed(c, `${c.upload}?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': contentType },
    body: JSON.stringify(resource),
  });
  const location = res.headers.get('location');
  if (res.status !== 200 || !location) throw await errorOf(res);
  return location;
};

const RETRY = [500, 502, 503, 504];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where the session stands: the next byte to send, or the finished video. */
const sessionStatus = async (c: YouTubeClient, session: string, size: number): Promise<{ next: number } | { video: Json }> => {
  const res = await authed(c, session, { method: 'PUT', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${size}` } });
  if (res.status === 200 || res.status === 201) return { video: (await res.json()) as Json };
  if (res.status === 308) {
    const m = /bytes=0-(\d+)/.exec(res.headers.get('range') ?? '');
    return { next: m ? Number(m[1]) + 1 : 0 };
  }
  if (res.status === 404) throw new YouTubeError('session_expired', 'the upload session expired', 404);
  throw await errorOf(res);
};

/**
 * Sends the file to the session in one request; after a lost connection or a 5xx asks where the upload stands and
 * sends the rest, up to 5 times. A session that already finished gives back its video without sending anything.
 */
export const sendVideo = async (c: YouTubeClient, session: string, file: string, contentType = 'video/mp4', resume = false): Promise<Json> => {
  const data = readFileSync(file);
  const size = data.length;
  let next = 0;
  if (resume) {
    const s = await sessionStatus(c, session, size);
    if ('video' in s) return s.video;
    next = s.next;
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const headers: Record<string, string> = { 'Content-Type': contentType, 'Content-Length': String(size - next) };
    if (next > 0) headers['Content-Range'] = `bytes ${next}-${size - 1}/${size}`;
    let res: Response | undefined;
    try {
      res = await authed(c, session, { method: 'PUT', headers, body: data.subarray(next) });
    } catch {
      res = undefined; // the connection dropped: ask where the upload stands
    }
    if (res && (res.status === 200 || res.status === 201)) return (await res.json()) as Json;
    if (res && res.status === 404) throw new YouTubeError('session_expired', 'the upload session expired', 404);
    if (res && !RETRY.includes(res.status) && res.status !== 308) throw await errorOf(res);
    await sleep((c.backoffMs ?? 1000) * 2 ** attempt);
    const s = await sessionStatus(c, session, size);
    if ('video' in s) return s.video;
    next = s.next;
  }
  throw new YouTubeError('upload_incomplete', 'the upload did not finish after 5 tries', 0);
};

export interface ShortStats {
  readonly id: string;
  readonly views?: number;
  readonly likes?: number;
  readonly comments?: number;
  readonly publishedAt?: string;
}

const n = (v: unknown): number | undefined => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : typeof v === 'number' ? v : undefined);

/** videos.list part=statistics,snippet, 50 ids a request; counts arrive as strings. */
export const videoStats = async (c: YouTubeClient, ids: readonly string[]): Promise<ShortStats[]> => {
  const out: ShortStats[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const res = await authed(c, `${c.api}/videos?part=statistics,snippet&id=${ids.slice(i, i + 50).join(',')}`, { method: 'GET' });
    if (!res.ok) throw await errorOf(res);
    const d = (await res.json()) as Json;
    for (const v of Array.isArray(d.items) ? d.items.filter(isObj) : []) {
      const st = isObj(v.statistics) ? v.statistics : {};
      const sn = isObj(v.snippet) ? v.snippet : {};
      out.push({ id: String(v.id), views: n(st.viewCount), likes: n(st.likeCount), comments: n(st.commentCount), ...(typeof sn.publishedAt === 'string' ? { publishedAt: sn.publishedAt } : {}) });
    }
  }
  return out;
};

/** channels.list mine=true: the subscriber count (rounded by YouTube to three significant figures). */
export const subscriberCount = async (c: YouTubeClient): Promise<number | undefined> => {
  const res = await authed(c, `${c.api}/channels?part=statistics&mine=true`, { method: 'GET' });
  if (!res.ok) throw await errorOf(res);
  const d = (await res.json()) as Json;
  const ch = Array.isArray(d.items) ? d.items.find(isObj) : undefined;
  return ch && isObj(ch.statistics) ? n(ch.statistics.subscriberCount) : undefined;
};

/** The id in a YouTube link (shorts/<id>, watch?v=<id>, youtu.be/<id>) or the id itself. */
export const youtubeId = (s: string): string | undefined =>
  /(?:shorts\/|[?&]v=|youtu\.be\/)([\w-]{11})(?![\w-])/.exec(s)?.[1] ?? (/^[\w-]{11}$/.test(s.trim()) ? s.trim() : undefined);
