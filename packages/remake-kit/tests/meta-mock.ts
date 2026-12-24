/**
 * A stand-in for graph.facebook.com and rupload.facebook.com that answers as the Instagram Platform documents (read
 * 2026-12-24, v27.0): content_publishing_limit, the resumable REELS container, the upload with Authorization: OAuth,
 * offset and file_size, the container status, media_publish, the permalink, insights and followers_count; the error
 * envelope { error: { message, type, code, error_subcode, fbtrace_id } }. It records every request.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MetaMockOptions {
  quota?: { used: number; total: number };
  /** refuse is_ai_generated on a resumable container (code 100) */
  rejectAiLabel?: boolean;
  /** container status_code answers in order, the last repeated; FINISHED when none */
  statuses?: string[];
  /** take only this many bytes of the first upload, then answer 500 (retriable) */
  dropAfter?: number;
  insights?: Record<string, number>;
  followers?: number;
}

export interface MetaMock {
  readonly base: string;
  readonly requests: { method: string; path: string; url: string; headers: IncomingMessage['headers']; body: Buffer }[];
  readonly received: () => number;
  readonly published: () => number;
  close(): Promise<void>;
}

const body = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => res(Buffer.concat(parts)));
  });

export const CONTAINER = '17890000000000001';
export const MEDIA = '18000000000000001';

export const startMetaMock = async (o: MetaMockOptions = {}): Promise<MetaMock> => {
  const requests: MetaMock['requests'] = [];
  let received = 0;
  let size = 0;
  let uploads = 0;
  let published = 0;
  let statusIndex = 0;
  const err = (code: number, message: string, subcode?: number) => ({ error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: 'trace-1' } });
  const server: Server = createServer(async (req, res) => {
    const b = await body(req);
    const url = req.url ?? '';
    const path = url.split('?')[0] as string;
    requests.push({ method: req.method ?? '', path, url, headers: req.headers, body: b });
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (path.startsWith('/ig-api-upload/v27.0/')) {
      if (req.headers.authorization !== 'OAuth good-token') return json(400, { debug_info: { retriable: false, type: 'ProcessingFailedError', message: 'unauthorized user request' } });
      const offset = Number(req.headers.offset);
      size = Number(req.headers.file_size);
      if (offset !== received || b.length !== size - offset) return json(400, { debug_info: { retriable: false, type: 'ProcessingFailedError', message: `offset ${offset}, ${b.length} bytes, have ${received}` } });
      uploads++;
      if (o.dropAfter !== undefined && uploads === 1) {
        received = offset + Math.min(o.dropAfter, b.length);
        return json(500, { debug_info: { retriable: true, type: 'ProcessingFailedError', message: 'connection reset' } });
      }
      received = size;
      return json(200, { success: true, message: 'Upload successful.' });
    }
    if (req.headers.authorization !== 'Bearer good-token') return json(400, err(190, 'Invalid OAuth access token - Cannot parse access token'));
    const m = /^\/v27\.0\/(.+)$/.exec(path);
    const rest = m?.[1] ?? '';
    const payload = b.length ? (JSON.parse(b.toString()) as Record<string, unknown>) : {};
    if (rest === 'ig-1/content_publishing_limit') {
      const q = o.quota ?? { used: 0, total: 50 };
      return json(200, { data: [{ quota_usage: q.used, config: { quota_total: q.total, quota_duration: 86400 } }] });
    }
    if (rest === 'ig-1/media' && req.method === 'POST') {
      if (payload.media_type !== 'REELS' || payload.upload_type !== 'resumable') return json(400, err(100, 'media_type REELS and upload_type resumable expected'));
      if (o.rejectAiLabel && 'is_ai_generated' in payload) return json(400, err(100, '(#100) Param is_ai_generated is not supported for this upload type'));
      const port = (server.address() as AddressInfo).port;
      return json(200, { id: CONTAINER, uri: `http://127.0.0.1:${port}/ig-api-upload/v27.0/${CONTAINER}` });
    }
    if (rest === CONTAINER && req.method === 'GET') {
      const list = o.statuses ?? ['FINISHED'];
      const code = list[Math.min(statusIndex++, list.length - 1)];
      return json(200, { id: CONTAINER, status_code: code, ...(code === 'ERROR' ? { status: 'Error: 2207026' } : {}), video_status: { uploading_phase: { status: received < size ? 'in_progress' : 'complete', bytes_transferred: received } } });
    }
    if (rest === 'ig-1/media_publish' && req.method === 'POST') {
      if (payload.creation_id !== CONTAINER) return json(400, err(24, 'The media is not found', 2207006));
      published++;
      return json(200, { id: MEDIA });
    }
    if (rest === MEDIA && req.method === 'GET') return json(200, { id: MEDIA, permalink: 'https://www.instagram.com/reel/ABC123xyz/', shortcode: 'ABC123xyz' });
    if (rest === `${MEDIA}/insights`) {
      const v = o.insights ?? { views: 1200, likes: 90, comments: 8, shares: 5, saved: 12 };
      return json(200, { data: Object.entries(v).map(([name, value]) => ({ name, period: 'lifetime', values: [{ value }], title: name, id: `${MEDIA}/insights/${name}/lifetime` })) });
    }
    if (rest === 'ig-1' && req.method === 'GET') return json(200, { id: 'ig-1', followers_count: o.followers ?? 2000 });
    json(404, err(803, `unknown path ${path}`));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, requests, received: () => received, published: () => published, close: () => new Promise((r) => server.close(() => r())) };
};
