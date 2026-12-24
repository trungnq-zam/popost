/**
 * A stand-in for open.tiktokapis.com that answers as the Content Posting API documents (read 2026-12-24): the error
 * envelope { data, error: { code, message, log_id } }, the inbox and direct init, the chunked PUT with Content-Range
 * (206 then 201), the status fetch, and the form-encoded token refresh; and the Display API's video query (at most 20
 * ids, `fields` in the query string) and user info. It records every request for the tests.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockOptions {
  /** access tokens the server accepts */
  tokens?: string[];
  privacyOptions?: string[];
  /** status answers in order, the last repeated */
  statuses?: { status: string; fail_reason?: string; publicaly_available_post_id?: string[] }[];
  /** an error code the init answers with (HTTP status beside it) */
  initError?: { code: string; http: number };
  /** the creator's videos the video query knows */
  videos?: { id: string; create_time: number; view_count: number; like_count?: number; comment_count?: number; share_count?: number }[];
  followers?: number;
  /** an error code the user info answers with (scope_not_authorized when user.info.stats was not granted) */
  userInfoError?: string;
}

export interface Mock {
  readonly base: string;
  readonly requests: { method: string; path: string; url: string; headers: IncomingMessage['headers']; body: Buffer }[];
  readonly received: () => number;
  close(): Promise<void>;
}

const body = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => res(Buffer.concat(parts)));
  });

export const startMock = async (o: MockOptions = {}): Promise<Mock> => {
  const tokens = new Set(o.tokens ?? ['good-token']);
  const requests: Mock['requests'] = [];
  let expectedSize = 0;
  let received = 0;
  let statusIndex = 0;
  const ok = { code: 'ok', message: '', log_id: 'log-1' };
  const server: Server = createServer(async (req, res) => {
    const b = await body(req);
    const path = (req.url ?? '').split('?')[0] as string;
    requests.push({ method: req.method ?? '', path, url: req.url ?? '', headers: req.headers, body: b });
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (path === '/v2/oauth/token/') {
      const form = new URLSearchParams(b.toString());
      if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === 'refresh-1') {
        tokens.add('fresh-token');
        return json(200, { access_token: 'fresh-token', expires_in: 7200, refresh_token: 'refresh-2', refresh_expires_in: 15552000, open_id: 'u1', scope: 'video.upload,video.publish', token_type: 'Bearer' });
      }
      return json(400, { error: 'invalid_request', error_description: 'bad refresh token', log_id: 'log-2' });
    }
    if (path === '/upload') {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers['content-range'] ?? ''));
      if (!range || Number(req.headers['content-length']) !== b.length) return void res.writeHead(400).end();
      const [a, z, total] = [Number(range[1]), Number(range[2]), Number(range[3])];
      if (a !== received || z - a + 1 !== b.length || total !== expectedSize) return void res.writeHead(416).end();
      received = z + 1;
      res.writeHead(received === expectedSize ? 201 : 206, { 'Content-Range': `bytes 0-${received - 1}/${expectedSize}` });
      return void res.end();
    }
    const auth = String(req.headers.authorization ?? '');
    if (!tokens.has(auth.replace(/^Bearer /, ''))) return json(401, { data: {}, error: { code: 'access_token_invalid', message: 'The access token is invalid or not found in the request.', log_id: 'log-3' } });
    const payload = b.length ? (JSON.parse(b.toString()) as Record<string, Record<string, number>>) : {};
    if (path === '/v2/post/publish/creator_info/query/') {
      return json(200, { data: { creator_username: 'tester', privacy_level_options: o.privacyOptions ?? ['SELF_ONLY'], comment_disabled: false, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 600 }, error: ok });
    }
    if (path === '/v2/post/publish/inbox/video/init/' || path === '/v2/post/publish/video/init/') {
      if (o.initError) return json(o.initError.http, { data: {}, error: { code: o.initError.code, message: 'refused', log_id: 'log-4' } });
      expectedSize = Number(payload.source_info?.video_size);
      received = 0;
      const port = (server.address() as AddressInfo).port;
      return json(200, { data: { publish_id: 'v_pub_123', upload_url: `http://127.0.0.1:${port}/upload?token=abc` }, error: ok });
    }
    if (path === '/v2/post/publish/status/fetch/') {
      const list = o.statuses ?? [{ status: 'SEND_TO_USER_INBOX' }];
      const s = list[Math.min(statusIndex++, list.length - 1)];
      // emit int64 ids as JSON numbers, as TikTok does: written by hand so JavaScript never rounds them
      const ids = s?.publicaly_available_post_id;
      const { publicaly_available_post_id: _ids, ...rest } = s ?? { status: 'unknown' };
      const text = JSON.stringify({ data: { ...rest, uploaded_bytes: received }, error: ok }).replace('"data":{', ids ? `"data":{"publicaly_available_post_id":[${ids.join(',')}],` : '"data":{');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return void res.end(text);
    }
    if (path === '/v2/video/query/' && req.method === 'POST') {
      const fields = new URL(req.url ?? '', 'http://x').searchParams.get('fields')?.split(',') ?? [];
      const ids = (payload as unknown as { filters?: { video_ids?: string[] } }).filters?.video_ids ?? [];
      if (!ids.length || ids.length > 20) return json(400, { data: {}, error: { code: 'invalid_params', message: 'video_ids: 1 to 20', log_id: 'log-6' } });
      const videos = (o.videos ?? []).filter((v) => ids.includes(v.id)).map((v) => Object.fromEntries(Object.entries(v).filter(([k]) => fields.includes(k))));
      return json(200, { data: { videos }, error: ok });
    }
    if (path === '/v2/user/info/' && req.method === 'GET') {
      if (o.userInfoError) return json(401, { data: {}, error: { code: o.userInfoError, message: 'The user did not authorize the scope required for completing this request.', log_id: 'log-7' } });
      return json(200, { data: { user: { follower_count: o.followers ?? 0, video_count: (o.videos ?? []).length } }, error: ok });
    }
    json(404, { data: {}, error: { code: 'not_found', message: path, log_id: 'log-5' } });
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, requests, received: () => received, close: () => new Promise((res) => server.close(() => res())) };
};
