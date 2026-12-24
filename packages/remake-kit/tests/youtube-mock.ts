/**
 * A stand-in for the YouTube Data API's resumable upload (read 2026-12-24): the session start (200 + Location), the
 * PUT of the bytes (201 with the video), the status check with Content-Range: bytes * /TOTAL (308 + Range), the 404 of
 * an expired session; videos.list and channels.list with counts as strings; the token refresh. It records requests.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface YtMockOptions {
  tokens?: string[];
  /** take only this many bytes of the first PUT, then answer 503 */
  dropAfter?: number;
  /** the first status check answers 404 (the session expired) */
  expire?: boolean;
  /** the session start answers with this error */
  initError?: { reason: string; http: number };
  stats?: Record<string, { viewCount: string; likeCount: string; commentCount: string; publishedAt: string }>;
  subscribers?: string;
}

export interface YtMock {
  readonly base: string;
  readonly requests: { method: string; path: string; url: string; headers: IncomingMessage['headers']; body: Buffer }[];
  readonly received: () => number;
  readonly sessions: () => number;
  readonly resource: () => Record<string, unknown> | undefined;
  close(): Promise<void>;
}

const body = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => res(Buffer.concat(parts)));
  });

export const VIDEO_ID = 'abcDEF12345';

export const startYtMock = async (o: YtMockOptions = {}): Promise<YtMock> => {
  const tokens = new Set(o.tokens ?? ['yt-good']);
  const requests: YtMock['requests'] = [];
  let received = 0;
  let total = 0;
  let puts = 0;
  let sessions = 0;
  let expired = !o.expire;
  let resource: Record<string, unknown> | undefined;
  const server: Server = createServer(async (req, res) => {
    const b = await body(req);
    const url = req.url ?? '';
    const path = url.split('?')[0] as string;
    const q = new URL(url, 'http://x').searchParams;
    requests.push({ method: req.method ?? '', path, url, headers: req.headers, body: b });
    const json = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(payload));
    };
    const gerr = (code: number, reason: string, message: string) => json(code, { error: { code, message, errors: [{ message, domain: 'youtube', reason }], status: code === 401 ? 'UNAUTHENTICATED' : 'FAILED_PRECONDITION' } });
    if (path === '/token') {
      const form = new URLSearchParams(b.toString());
      if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === 'yt-refresh' && form.get('client_id') === 'cid') {
        tokens.add('yt-fresh');
        return json(200, { access_token: 'yt-fresh', expires_in: 3599, scope: 'https://www.googleapis.com/auth/youtube.upload', token_type: 'Bearer' });
      }
      return json(400, { error: 'invalid_grant', error_description: 'Bad Request' });
    }
    if (!tokens.has(String(req.headers.authorization ?? '').replace(/^Bearer /, ''))) return gerr(401, 'authError', 'Request had invalid authentication credentials.');
    const done = () => json(201, { kind: 'youtube#video', id: VIDEO_ID, snippet: (resource?.snippet ?? {}) as object, status: { ...((resource?.status ?? {}) as object), uploadStatus: 'uploaded' } });
    if (path === '/upload/youtube/v3/videos' && req.method === 'POST') {
      if (o.initError) return gerr(o.initError.http, o.initError.reason, 'refused');
      if (q.get('uploadType') !== 'resumable' || q.get('part') !== 'snippet,status' || !req.headers['x-upload-content-length'] || !req.headers['x-upload-content-type']) return gerr(400, 'badRequest', 'resumable start expected');
      total = Number(req.headers['x-upload-content-length']);
      received = 0;
      sessions++;
      resource = JSON.parse(b.toString()) as Record<string, unknown>;
      const port = (server.address() as AddressInfo).port;
      res.writeHead(200, { Location: `http://127.0.0.1:${port}/upload/youtube/v3/videos?uploadType=resumable&upload_id=s${sessions}`, 'Content-Length': '0' });
      return void res.end();
    }
    if (path === '/upload/youtube/v3/videos' && req.method === 'PUT') {
      if (q.get('upload_id') !== `s${sessions}`) return gerr(404, 'notFound', 'unknown session');
      const range = String(req.headers['content-range'] ?? '');
      if (/^bytes \*\/\d+$/.test(range)) {
        if (!expired) {
          expired = true;
          return gerr(404, 'notFound', 'session expired');
        }
        if (received === total) return done();
        res.writeHead(308, received ? { Range: `bytes=0-${received - 1}` } : {});
        return void res.end();
      }
      const start = range ? Number(/^bytes (\d+)-/.exec(range)?.[1]) : 0;
      if (start !== received || Number(req.headers['content-length']) !== b.length) return gerr(400, 'badContent', `start ${start}, have ${received}`);
      puts++;
      if (o.dropAfter !== undefined && puts === 1) {
        received = Math.min(o.dropAfter, b.length);
        return gerr(503, 'backendError', 'try again');
      }
      received = start + b.length;
      if (received !== total) return gerr(400, 'badContent', 'short body');
      return done();
    }
    if (path === '/youtube/v3/videos' && req.method === 'GET') {
      const ids = (q.get('id') ?? '').split(',');
      const stats = o.stats ?? {};
      return json(200, { kind: 'youtube#videoListResponse', items: ids.filter((id) => stats[id]).map((id) => {
        const s = stats[id] as NonNullable<YtMockOptions['stats']>[string];
        return { kind: 'youtube#video', id, snippet: { publishedAt: s.publishedAt, title: 't' }, statistics: { viewCount: s.viewCount, likeCount: s.likeCount, favoriteCount: '0', commentCount: s.commentCount } };
      }) });
    }
    if (path === '/youtube/v3/channels' && q.get('mine') === 'true') return json(200, { items: [{ id: 'UC1', statistics: { viewCount: '9000', subscriberCount: o.subscribers ?? '1230', hiddenSubscriberCount: false, videoCount: '4' } }] });
    gerr(404, 'notFound', path);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, requests, received: () => received, sessions: () => sessions, resource: () => resource, close: () => new Promise((r) => server.close(() => r())) };
};
