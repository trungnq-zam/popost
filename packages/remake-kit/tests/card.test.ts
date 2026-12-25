import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundleSource, cardFrom, cardHtml, makeCard, speechText } from '../src/card';
import type { Cue, Reading } from '../src/draft';
import { popostCommand, runPopost } from '../src/popost';
import type { Quote } from '../src/quote';
import { hasMediaTools, hasPopost } from './helpers';

const cue = (text: string, start: number, end: number, y = 0.7): Cue => ({ text, start, end, box: [0.1, y, 0.8, 0.05], size: 0.045, role: 'text', samples: 4 });

/** A 12-second reading at 30 fps: a filmed shot, a screen recording, a title card. */
const reading = (speech: string[] = ['narration'], cues: Cue[] = [cue('Bạn đang hỏi AI sai cách?', 15, 80), cue('giao vai trò rõ ràng', 100, 170), cue('đủ bối cảnh', 200, 330)]): Reading => ({
  fps: 30,
  width: 1080,
  height: 1920,
  frames: 360,
  shots: [{ index: 0, start: 0, end: 90 }, { index: 1, start: 90, end: 180 }, { index: 2, start: 180, end: 360 }],
  cuts: new Map([[1, { kind: 'cut', frames: 0 }], [2, { kind: 'fade', frames: 6 }]]),
  cues,
  likely: new Map(),
  speechKinds: speech,
  speechConfirmed: true,
  notes: [],
});
const draft = (kinds: string[]) => ({ shots: kinds.map((k) => ({ layers: k ? [{ role: 'content', kind: k }] : [] })) });
const quote = { tiers: [{ tier: 'free', credits: 0, clips: [] }, { tier: 'budget', credits: 17, clips: [{}] }, { tier: 'premium', credits: 70, clips: [{}] }], model: { id: 'seedance-2-mini', label: 'Seedance 2 Mini' }, balance: 5 } as unknown as Quote;

describe('the card', () => {
  it('reads the opening, the pace, the text, the speech and prices the remake', () => {
    const c = cardFrom(reading(), draft(['footage', 'screen', '']), quote, { input: 'x.mp4' });
    expect(c).toMatchObject({ seconds: 12, size: '1080×1920', shots: 3, hook: { text: 'Bạn đang hỏi AI sai cách?', kind: 'câu hỏi', at: 0.5 } });
    expect(c.pace).toEqual({ secondsPerShot: 4, cutsPer10s: 1.7, shortest: 3, longest: 6, transitions: { cut: 1, fade: 1 } });
    expect(c.text).toEqual({ lines: 3, avgChars: 19, position: 'dưới', sizePct: 4.5 }); // (25 + 20 + 11) ÷ 3
    expect(c.difficulty).toEqual({ level: 'vừa', clips: 1, clipSeconds: 3, captures: 1, scenes: 1, reasons: ['có lời dẫn: cần giọng đọc (popost.ai hoặc dịch vụ của bạn)', '1 cảnh quay cần clip (3 giây)', '1 cảnh quay màn hình (miễn phí)'] });
    expect(c.cost).toEqual({ free: 0, budget: 17, premium: 70, model: 'Seedance 2 Mini', balance: 5 });
  });

  it('easy with graphics and screens only; hard with a person speaking on camera or four filmed shots', () => {
    expect(cardFrom(reading(['none']), draft(['screen', '', '']), undefined, { input: 'x' }).difficulty).toMatchObject({ level: 'dễ', reasons: ['1 cảnh quay màn hình (miễn phí)', 'chỉ đồ hoạ và quay màn hình: làm được ở mức 0 đồng'] });
    expect(cardFrom(reading(['on-camera']), draft(['', '', '']), undefined, { input: 'x' }).difficulty.level).toBe('khó');
    const four = { ...reading(['none']), shots: [0, 1, 2, 3].map((i) => ({ index: i, start: i * 90, end: (i + 1) * 90 })) };
    expect(cardFrom(four, draft(['footage', 'person', 'product', 'footage']), undefined, { input: 'x' }).difficulty.level).toBe('khó');
    // no on-screen text: no hook
    expect(cardFrom(reading(['none'], []), draft(['', '', '']), undefined, { input: 'x' }).hook).toEqual({});
    expect(speechText(['narration', 'fragments', 'mystery'])).toBe('lời dẫn, vài mảnh lời ngắn, mystery');
  });

  it('takes a PostBundle of popost link parse: its link, author, numbers and video', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-bundle-'));
    writeFileSync(join(dir, 'postbundle.json'), JSON.stringify({ schema: 'postbundle.v1', platform: 'tiktok', sourceURL: 'https://www.tiktok.com/@a/video/1', title: 'Mẹo AI', author: { name: 'A', handle: '@a' }, stats: { views: 120000, likes: 9000 }, publishedAt: '2026-12-20T08:00:00+07:00', resources: [{ id: '01', kind: 'image', path: '01.jpg' }, { id: 'video', kind: 'video', path: 'video.mp4' }] }));
    expect(bundleSource(join(dir, 'postbundle.json'))).toEqual({ source: { input: join(dir, 'postbundle.json'), platform: 'tiktok', url: 'https://www.tiktok.com/@a/video/1', title: 'Mẹo AI', author: '@a', publishedAt: '2026-12-20T08:00:00+07:00', stats: { views: 120000, likes: 9000 } }, video: join(dir, 'video.mp4') });
  });

  it('the page escapes what comes from the post and loads nothing from elsewhere', () => {
    const html = cardHtml(cardFrom(reading(), draft(['footage', 'screen', '']), quote, { input: 'x.mp4', title: '<script>alert(1)</script>', url: 'https://example.com/v' }), 'card-look/at-01.jpg');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('<img src="card-look/at-01.jpg"');
    expect(html).toContain('tiết kiệm: 17');
    expect(html).toContain('prefers-color-scheme:dark');
  });

  it('a bundle without a video is refused with the reason; a folder that is neither is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-bundle-'));
    writeFileSync(join(dir, 'postbundle.json'), JSON.stringify({ schema: 'postbundle.v1', resources: [] }));
    const run = () => Promise.reject(new Error('popost is not needed'));
    expect((await makeCard(run, {}, { input: dir })).error).toContain('không có video');
    const empty = mkdtempSync(join(tmpdir(), 'rk-empty-'));
    expect((await makeCard(run, {}, { input: empty })).error).toContain('không phải thư mục rk analyze');
  });
});

describe.skipIf(!hasPopost() || !hasMediaTools())('rk card on a drawn video', () => {
  it('reads it on this machine and writes card.json and card.html; a second card reuses the reading', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-card-'));
    const page = join(dir, 'page.html');
    writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:540px;height:960px;overflow:hidden;background:#1d3557;font-family:Helvetica,Arial,sans-serif}
      p{position:absolute;left:40px;right:40px;margin:0;font-size:44px;font-weight:700;color:#fff}</style></head>
      <body><p style="top:620px">Ba cách hỏi AI cho đúng</p></body></html>`);
    writeFileSync(join(dir, 'plan.json'), JSON.stringify([{ hold: 120 }]));
    const [cmd, ...pre] = popostCommand();
    execFileSync(cmd as string, [...pre, 'video', 'capture', `file://${page}`, '--size', '540x960', '--fps', '30', '--plan', join(dir, 'plan.json'), '--out', join(dir, 'clip.mp4')], { stdio: 'ignore' });
    const out = join(dir, 'card');
    const r = await makeCard(runPopost, process.env, { input: join(dir, 'clip.mp4'), dir: out });
    expect(r.error).toBeUndefined();
    expect(existsSync(join(out, 'card.json')) && existsSync(join(out, 'card.html'))).toBe(true);
    expect(r.card).toMatchObject({ shots: 1, size: '540×960' });
    expect(r.card?.seconds).toBeCloseTo(4, 0);
    if (process.platform === 'darwin' && r.card?.hook.text) expect(r.card.hook.kind).toBe('khẳng định');
    mkdirSync(join(out, 'x'), { recursive: true });
    const again = await makeCard(runPopost, process.env, { input: out });
    expect(again.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(out, 'card.json'), 'utf8')).shots).toBe(1);
  });
});
