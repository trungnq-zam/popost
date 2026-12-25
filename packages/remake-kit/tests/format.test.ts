import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../src/adapters';
import type { Cue, Reading } from '../src/draft';
import {
  addFormat,
  findFormat,
  formatId,
  formatKey,
  formatsOf,
  frameOf,
  libraryHtml,
  likeness,
  matchFormats,
  nameFormat,
  readLibrary,
  removeSample,
  revealOf,
  signatureFromReading,
  signatureFromTemplate,
  templateForPlan,
  verdictOf,
  type Signature,
} from '../src/format';
import { main, type Io } from '../src/main';
import { runPopost, type Runner, type RunResult } from '../src/popost';
import { modelsJson } from './fixtures';
import { hasMediaTools, hasPopost } from './helpers';

type Json = Record<string, unknown>;
const layer = (kind: string, box: number[]) => ({ id: kind, kind, box, look: '' });
const shot = (frames: number, source: string, content: Json[], reveal?: string) => ({ frames, source, note: '', elements: { layout: 'x', design: [], content, dropped: [], ...(reveal ? { captions: { base: 'white', reveal } } : {}) } });
const window = (kind = 'footage') => [layer('title', [0.27, 0.1, 0.46, 0.1]), layer(kind, [0, 0.219, 1, 0.781])];

/** The shape of the standard reference (muse_1): a brand band over a window, 7 shots and a 3-frame tail, 7 lines at the bottom. */
const museLike = (over: Json = {}): Json => ({
  format: 'popost-video-template',
  version: 1,
  name: 'muse-promo',
  source: { label: 'muse-promo', measure: 'sha256:aaaa' },
  canvas: { width: 1080, height: 1920, fps: 30 },
  frames: 609,
  shots: [
    shot(83, 'picture', window(), 'a sparkle burst: white petal strokes explode from the line'),
    shot(101, 'picture', window('screen'), 'sparkle burst'),
    shot(55, 'footage', window(), 'sparkle burst'),
    shot(38, 'footage', window(), 'sparkle burst'),
    shot(46, 'picture', window(), 'sparkle burst'),
    shot(107, 'picture', window(), 'sparkle burst'),
    shot(176, 'picture', window(), 'at once on the cut'),
    shot(3, 'colour', [], 'held from shot 7'),
  ],
  captions: { box: [0, 0.6, 1, 0.2], style: {}, line: { centre: 0.696, size: 0.048 }, beats: Array.from({ length: 7 }, (_, i) => ({ start: i * 80, end: i * 80 + 70 })), script: 'latin' },
  speech: { status: 'transcribed', kinds: ['fragments'] },
  ...over,
});

/** Five drawn cards, the words appearing one by one in the middle, a narrator. */
const listicle = (measure = 'sha256:bbbb'): Json => ({
  format: 'popost-video-template',
  version: 1,
  name: 'Top 5',
  source: { label: 'top-5', measure },
  canvas: { width: 1080, height: 1920, fps: 30 },
  frames: 300,
  shots: Array.from({ length: 5 }, () => shot(60, 'colour', [layer('title', [0.1, 0.4, 0.8, 0.1])], 'word by word pop')),
  captions: { box: [0, 0.45, 1, 0.1], style: {}, line: { centre: 0.5, size: 0.05 }, beats: Array.from({ length: 5 }, (_, i) => ({ start: i * 60, end: i * 60 + 50 })), script: 'latin' },
  speech: { status: 'confirmed', kinds: ['narration'] },
});

describe('the signature of a structure', () => {
  it('reads how the text appears from the reader\'s words; a line carried over says nothing', () => {
    expect(['word by word pop', 'typewriter, letter by letter', 'a sparkle burst', 'fades in', 'slides up from below', 'at once on the cut', 'held from shot 7', 'same as shot 2', '', 'wobbles'].map(revealOf)).toEqual(['từng từ', 'gõ chữ', 'hiệu ứng riêng', 'mờ dần', 'trượt, bật', 'hiện ngay', undefined, undefined, undefined, 'hiệu ứng riêng']);
  });

  it('the frame: a picture filling it, a picture in a band or window, drawn only', () => {
    expect(frameOf(shot(30, 'footage', [layer('footage', [0, 0, 1, 1])]), false)).toBe('toàn khung');
    expect(frameOf(shot(30, 'footage', window()), false)).toBe('khung trong');
    expect(frameOf(shot(30, 'colour', [layer('title', [0, 0, 1, 0.2])]), false)).toBe('đồ hoạ');
    expect(frameOf(shot(30, 'footage', [layer('footage', [0, 0, 1, 1])]), true)).toBe('khung trong');
    expect(frameOf({ source: 'footage' }, false)).toBe('toàn khung');
    expect(frameOf({ source: 'colour' }, false)).toBe('đồ hoạ');
  });

  it('a template: shots without the flash at the end, where the pictures come from, the lines, the frame, the text', () => {
    const s = signatureFromTemplate(museLike());
    expect(s).toEqual({ from: 'template', seconds: 20.3, shots: 7, secondsPerShot: 2.9, needs: { clip: 6, capture: 1, scene: 0 }, lines: 7, position: 'dưới', frame: 'khung trong', reveal: 'hiệu ứng riêng', speech: ['fragments'] });
    expect(formatKey(s)).toBe('7–10 cảnh · 6–9 dòng · khung trong · hiệu ứng riêng');
    expect(formatId(formatKey(s))).toMatch(/^f-[0-9a-f]{6}$/);
    expect(formatKey(signatureFromTemplate(listicle()))).toBe('4–6 cảnh · 3–5 dòng · đồ hoạ · từng từ');
    // a template without a reading of its frames, without captions
    const bare = signatureFromTemplate({ canvas: { width: 1080, height: 1920, fps: 30 }, shots: [{ frames: 90, source: 'footage' }] });
    expect(bare).toMatchObject({ shots: 1, lines: 0, frame: 'toàn khung', speech: [] });
    expect(bare.reveal).toBeUndefined();
    expect(formatKey(bare)).toBe('1 cảnh · không chữ · toàn khung · không hiện chữ');
    expect(() => signatureFromTemplate({ shots: [] })).toThrow(/not a popost template/);
  });

  it('a reading of the frames: what it can tell, with no frame and no way of appearing', () => {
    const cue = (text: string, start: number, end: number): Cue => ({ text, start, end, box: [0.1, 0.7, 0.8, 0.05], size: 0.045, role: 'text', samples: 4 });
    const reading: Reading = {
      fps: 30, width: 1080, height: 1920, frames: 366,
      shots: [{ index: 0, start: 0, end: 90 }, { index: 1, start: 90, end: 180 }, { index: 2, start: 180, end: 360 }, { index: 3, start: 360, end: 366 }],
      cuts: new Map(), cues: [cue('Bạn đang hỏi AI sai cách?', 15, 80), cue('giao vai trò rõ ràng', 100, 170)], likely: new Map(), speechKinds: ['narration'], speechConfirmed: true, notes: [],
    };
    const draft = { shots: ['footage', 'screen', '', ''].map((k) => ({ layers: k ? [{ role: 'content', kind: k }] : [] })) };
    expect(signatureFromReading(reading, draft)).toEqual({ from: 'reading', seconds: 12.2, shots: 3, secondsPerShot: 4.1, needs: { clip: 1, capture: 1, scene: 1 }, lines: 2, position: 'dưới', speech: ['narration'] });
  });
});

describe('how alike two structures are', () => {
  const muse = signatureFromTemplate(museLike());
  it('the same structure is 100%; what differs is listed, the largest first', () => {
    expect(likeness(muse, muse)).toEqual({ score: 1, differences: [] });
    const read: Signature = { from: 'reading', seconds: 20.3, shots: 7, secondsPerShot: 2.9, needs: { clip: 7, capture: 0, scene: 0 }, lines: 11, position: 'dưới', speech: ['fragments'] };
    const l = likeness(read, muse);
    expect(l.score).toBeGreaterThanOrEqual(0.85);
    expect(l.differences).toEqual(['11 dòng chữ so với 7', 'nguồn hình: 7 clip so với 6 clip, 1 quay màn hình']);
    const other = likeness(muse, signatureFromTemplate(listicle()));
    expect(other.score).toBeLessThan(0.5);
    expect(other.differences[0]).toContain('nguồn hình');
  });

  it('speech not read on one side is not held against it; the verdicts', () => {
    const silent = { ...muse, speech: [] };
    expect(likeness(silent, muse).score).toBe(1);
    expect([verdictOf(0.9), verdictOf(0.85), verdictOf(0.75), verdictOf(0.5)]).toEqual(['khớp', 'khớp', 'gần giống', 'khác']);
  });
});

/** A finished remake folder: its template, the reference, the remake, a card with its cover. */
const workDir = (tpl: Json, extra: { card?: boolean; remake?: boolean } = { card: true, remake: true }): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rk-format-work-'));
  mkdirSync(join(dir, 'template'));
  writeFileSync(join(dir, 'template', 'template.json'), JSON.stringify(tpl));
  writeFileSync(join(dir, 'template', 'slots.json'), '{}');
  writeFileSync(join(dir, 'reference.mp4'), 'reference');
  if (extra.remake) writeFileSync(join(dir, 'remake.mp4'), 'remake');
  if (extra.card) {
    writeFileSync(join(dir, 'card.json'), JSON.stringify({ source: { input: 'x', url: 'https://www.tiktok.com/@a/video/1', title: 'Mẹo <AI>' }, hook: { kind: 'câu hỏi', at: 0.5 } }));
    mkdirSync(join(dir, 'card-look'));
    writeFileSync(join(dir, 'card-look', 'at-01.jpg'), 'jpg');
  }
  return dir;
};
const noRun: Runner = () => Promise.reject(new Error('popost is not needed'));

describe('the library', () => {
  it('adds a remake folder with its videos; the same template again updates it; samples of one structure share a format', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-'));
    const work = workDir(museLike());
    const r = await addFormat(noRun, {}, lib, work, { now: new Date('2026-12-25T01:00:00Z') });
    expect(r.ok).toBe(true);
    const s = r.sample;
    expect(s).toMatchObject({ id: expect.stringMatching(/^muse-promo-[0-9a-f]{4}$/), name: 'muse-promo', identity: 'sha256:aaaa', hook: 'câu hỏi', reference: { url: 'https://www.tiktok.com/@a/video/1', title: 'Mẹo <AI>' } });
    for (const p of [s?.template, s?.reference?.video, s?.remake, s?.cover]) expect(existsSync(join(lib, p as string))).toBe(true);
    expect(readFileSync(join(lib, s?.remake as string), 'utf8')).toBe('remake');
    expect(r.notes).toEqual([]);
    expect(r.group).toMatchObject({ complete: true, samples: [s] });

    // the same template, added again from its own folder with a new name: one sample, brought up to date
    const again = await addFormat(noRun, {}, lib, join(work, 'template'), { name: 'Muse quảng cáo app' });
    expect(again.replaced).toBe(true);
    expect(again.sample?.id).toBe(s?.id);
    expect(again.sample?.remake).toBe(s?.remake);
    expect(Object.keys(readLibrary(lib).samples)).toHaveLength(1);

    // another reference with the same structure: same format, two samples; a different structure: a new format
    const twin = await addFormat(noRun, {}, lib, workDir(museLike({ name: 'muse-2', source: { label: 'm2', measure: 'sha256:cccc' } }), { remake: false }));
    expect(twin.sample?.format).toBe(s?.format);
    expect(twin.notes).toEqual(['chưa có remake mẫu: rk format add ' + (twin.sample?.from as string) + ' --remake <file.mp4> (rk make ghi remake.mp4)']);
    const other = await addFormat(noRun, {}, lib, workDir(listicle(), { card: false, remake: false }), { reference: 'https://youtube.com/shorts/x' });
    expect(other.sample?.format).not.toBe(s?.format);
    expect(other.sample?.reference).toEqual({ video: expect.any(String), url: 'https://youtube.com/shorts/x' });

    const groups = formatsOf(readLibrary(lib));
    expect(groups.map((g) => [g.samples.length, g.complete])).toEqual([[2, true], [1, false]]);
    expect(findFormat(readLibrary(lib), groups[0]?.id as string).sample?.id).toBe(s?.id); // the sample with a remake
    expect(findFormat(readLibrary(lib), twin.sample?.id as string).sample?.id).toBe(twin.sample?.id);
    expect(nameFormat(lib, groups[0]?.id as string, 'Quảng cáo app có band thương hiệu')?.name).toBe('Quảng cáo app có band thương hiệu');
    expect(findFormat(readLibrary(lib), 'quảng cáo app có band thương hiệu').group?.id).toBe(groups[0]?.id);
    expect(removeSample(lib, twin.sample?.id as string)).toBe(true);
    expect(existsSync(join(lib, 'samples', twin.sample?.id as string))).toBe(false);
    expect(removeSample(lib, 'nope')).toBe(false);
    expect(readFileSync(join(lib, 'index.html'), 'utf8')).toContain('1/20 định dạng có đủ video mẫu và remake mẫu');
  });

  it('refuses what is not a template, and a video that is not there', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-'));
    const empty = mkdtempSync(join(tmpdir(), 'rk-empty-'));
    expect((await addFormat(noRun, {}, lib, empty)).error).toContain('không có template.json');
    expect((await addFormat(noRun, {}, lib, join(empty, 'nope'))).code).toBe(2);
    expect((await addFormat(noRun, {}, lib, workDir(museLike()), { remake: join(empty, 'x.mp4') })).error).toContain('không có video remake');
    expect((await addFormat(noRun, {}, lib, workDir(museLike()), { reference: join(empty, 'x.mp4') })).error).toContain('không có video mẫu');
    expect(existsSync(join(lib, 'samples'))).toBe(false); // nothing copied for a refused add
  });

  it('makes a cover from the reference when there is no card', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-'));
    const calls: string[][] = [];
    const run: Runner = async (args) => {
      calls.push([...args]);
      const out = args[args.indexOf('--out') + 1] as string;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'at-01.jpg'), 'jpg');
      return { code: 0, stdout: '', stderr: '' };
    };
    const r = await addFormat(run, {}, lib, workDir(listicle(), { card: false, remake: true }));
    expect(calls[0]?.slice(0, 2)).toEqual(['video', 'look']);
    expect(r.sample?.cover).toMatch(/look\/at-01\.jpg$/);
  });

  it('matches a structure against the library, the closest format first', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-'));
    await addFormat(noRun, {}, lib, workDir(museLike()));
    await addFormat(noRun, {}, lib, workDir(listicle(), { card: false, remake: false }));
    const read: Signature = { from: 'reading', seconds: 19, shots: 7, secondsPerShot: 2.7, needs: { clip: 6, capture: 1, scene: 0 }, lines: 8, position: 'dưới', speech: ['fragments'] };
    const m = matchFormats(readLibrary(lib), read);
    expect(m.map((x) => [x.sample.name, x.verdict])).toEqual([['muse-promo', 'khớp'], ['Top 5', 'khác']]);
    expect(matchFormats(readLibrary(lib), read, 1)).toHaveLength(1);
  });

  it('the page escapes names, links only web addresses, plays the videos side by side', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-'));
    await addFormat(noRun, {}, lib, workDir(museLike({ name: '<b>x</b>' })), { reference: 'javascript:alert(1)' }).catch(() => undefined);
    const r = await addFormat(noRun, {}, lib, workDir(museLike({ name: '<b>x</b>' })));
    const html = libraryHtml(readLibrary(lib));
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
    expect(html).not.toContain('javascript:');
    // the remake shows its frame at half a second before it plays; the reference, its cover
    expect(html).toContain(`<video src="samples/${r.sample?.id as string}/remake.mp4#t=0.5"`);
    expect(html).toContain(`poster="samples/${r.sample?.id as string}/cover.jpg"`);
    expect(html).toContain('prefers-color-scheme:dark');
  });

  it('copies a format\'s template into a new folder for rk plan, never over a template already there', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-'));
    const r = await addFormat(noRun, {}, lib, workDir(museLike()));
    const work = join(mkdtempSync(join(tmpdir(), 'rk-new-')), 'remake-1');
    const t = templateForPlan(lib, r.sample?.format as string, work);
    expect(t.ok && t.sample.id).toBe(r.sample?.id);
    expect(existsSync(join(work, 'template', 'template.json'))).toBe(true);
    expect(templateForPlan(lib, r.sample?.id as string, work)).toEqual({ ok: false, error: `${join(work, 'template')} đã có: dùng một thư mục mới cho remake từ định dạng` });
    expect(templateForPlan(lib, 'f-000000', work).ok).toBe(false);
  });
});

describe('from the command line', () => {
  const show = { ok: true, slots: { shots: Array.from({ length: 8 }, (_, i) => ({ at: `shots[${i}]` })), captions: { lines: Array.from({ length: 7 }, (_, i) => ({ at: `captions[${i}]`, seconds: 2, max: { cjk: 20, latin: 37 }, example: { text: `line ${i + 1}` } })) } } };
  const runner: Runner = async (args): Promise<RunResult> => {
    const key = args.slice(0, 3).join(' ');
    const json = key === 'video template show' ? show : key === 'video generate --models' ? modelsJson : key === 'account' ? { credits: { balance: 0 } } : { ok: true };
    return { code: 0, stdout: '', stderr: '', json };
  };

  it('add, list, match a template folder, name; plan a new remake from the format without its reference', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-cli-'));
    const out: string[] = [];
    const io: Io = { out: (s) => out.push(s), err: (s) => out.push(s), env: { RK_FORMATS: lib }, run: runner, nodeVersion: 'v22.22.2' };
    const work = workDir(museLike());
    expect(await main(['format', 'add', work], io)).toBe(0);
    expect(out.join('')).toMatch(/thêm mẫu muse-promo-[0-9a-f]{4} vào định dạng f-[0-9a-f]{6} \(1 mẫu\)/);
    expect(await main(['format', 'list'], io)).toBe(0);
    expect(out.join('')).toContain('1/20 định dạng có đủ video mẫu và remake mẫu');
    out.length = 0;
    expect(await main(['format', 'match', join(work, 'template')], io)).toBe(0);
    expect(out.join('')).toMatch(/100%\s+khớp/);
    expect(out.join('')).toContain('rk plan <thư mục mới> --format muse-promo-');
    const id = readLibrary(lib).samples;
    const sample = Object.values(id)[0];
    expect(await main(['format', 'name', sample?.format as string, 'Quảng', 'cáo', 'app'], io)).toBe(0);

    out.length = 0;
    const next = join(mkdtempSync(join(tmpdir(), 'rk-plan-format-')), 'remake-2');
    expect(await main(['plan', next, '--format', sample?.format as string, '--tier', 'free'], io)).toBe(0);
    expect(out.join('')).toContain(`định dạng ${sample?.format as string} (Quảng cáo app), mẫu ${sample?.id as string}`);
    const planJson = JSON.parse(readFileSync(join(next, 'plan.json'), 'utf8')) as Json;
    expect(planJson.format).toEqual({ id: sample?.format, sample: sample?.id, key: sample?.key, name: 'Quảng cáo app' });
    expect(readFileSync(join(next, 'PLAN.md'), 'utf8')).toContain('Định dạng: Quảng cáo app');
    expect((JSON.parse(readFileSync(join(next, 'fill.draft.json'), 'utf8')) as { captions: string[] }).captions).toHaveLength(7);
    // the folder has a template now: a second plan from a format is refused, --template and --format together too
    expect(await main(['plan', next, '--format', sample?.format as string], io)).toBe(1);
    expect(await main(['plan', next, '--format', 'x', '--template', 't'], io)).toBe(2);
    expect(await main(['format', 'remove', sample?.id as string], io)).toBe(0);
    expect(await main(['format', 'match'], io)).toBe(2);
    expect(await main(['format'], io)).toBe(2);
  });
});

const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');

describe.skipIf(!hasPopost() || !existsSync(demo) || !hasMediaTools())('rk plan --format on the popost demo template', () => {
  it('plans a new remake from the library with popost itself, no reference read', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'rk-formats-demo-'));
    const src = mkdtempSync(join(tmpdir(), 'rk-demo-'));
    cpSync(demo, join(src, 'template'), { recursive: true });
    const added = await addFormat(runPopost, process.env, lib, src, { name: 'demo' });
    expect(added.ok).toBe(true);
    const out: string[] = [];
    const io: Io = { out: (s) => out.push(s), err: (s) => out.push(s), env: { ...process.env, RK_FORMATS: lib }, run: runPopost, nodeVersion: process.version };
    const next = join(src, 'new');
    expect(await main(['plan', next, '--format', added.sample?.id as string], io)).toBe(0);
    expect((JSON.parse(readFileSync(join(next, 'fill.draft.json'), 'utf8')) as { captions: string[] }).captions).toHaveLength(5);
    expect(existsSync(join(next, 'ref'))).toBe(false);
  });
});
