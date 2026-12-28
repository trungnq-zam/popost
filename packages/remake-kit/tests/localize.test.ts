import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ocrAdapter, packageRoot } from '../src/adapters';
import type { ExportResult } from '../src/export';
import { extract, leftFor, localFill, localize, mergeSheet, sceneTexts, sourceWords, tooLong, translateScene, type Sheet } from '../src/localize';
import { main, type Io } from '../src/main';
import { make } from '../src/make';
import { plan } from '../src/plan';
import { runPopost, type Runner, type RunResult } from '../src/popost';
import { hasMediaTools, hasPopost } from './helpers';

const SCENE = `<!doctype html><html><head><meta charset="utf-8"><title>Không dịch</title><style>.t{content:"không"}</style></head>
<body>Mở đầu
  <div class="t">
    Ba bước   đơn giản
  </div><p>Giá &amp; quà</p><script>const s = "Ba bước đơn giản";</script><!-- Ba bước đơn giản --><p>Ba bước đơn giản</p><span>2026</span>
</body></html>`;

describe('the words of a scene page', () => {
  it('reads the shown texts once each, outside the head, scripts, styles and comments', () => {
    expect(sceneTexts(SCENE)).toEqual(['Mở đầu', 'Ba bước đơn giản', 'Giá & quà']);
  });

  it('replaces them with the spacing kept and the markup escaped, leaving scripts alone', () => {
    const r = translateScene(SCENE, new Map([['Ba bước đơn giản', 'Three simple steps'], ['Giá & quà', 'Price & <gift>'], ['Mở đầu', 'Opening']]));
    expect(r.replaced).toBe(4);
    expect(r.html).toContain('<div class="t">\n    Three simple steps\n  </div>');
    expect(r.html).toContain('<p>Price &amp; &lt;gift&gt;</p>');
    expect(r.html).toContain('const s = "Ba bước đơn giản";');
    expect(r.html).toContain('<!-- Ba bước đơn giản -->');
    expect(r.html).toContain('<body>Opening');
    expect(r.html).toContain('<title>Không dịch</title>');
  });
});

const slots = { captions: [{ index: 0, seconds: 1.5, latin: 20, cjk: 10, example: '', shown: true }, { index: 1, seconds: 2, latin: 24, cjk: 12, example: '', shown: true }], words: [] };
const fill = { shots: [{ footage: 'assets/clip-01.mp4' }, { scene: 'scenes/shot-02.html', words: ['Mới'] }], captions: ['Sản phẩm *mới*', 'Chỉ cần ba bước'], narration: ['Sản phẩm mới, chỉ cần ba bước.'], bar: ['Bước 1'], say: [{ text: 'Popost', as: 'pốp pốt' }] };

describe('the sheet', () => {
  const lines = extract({ fill, scenes: new Map([['scenes/shot-02.html', SCENE]]), post: { title: 'Ra mắt sản phẩm', hashtags: '#sanpham' }, slots });

  it('lists every line with its place and room', () => {
    expect(lines.map((l) => l.id)).toEqual(['caption 1', 'caption 2', 'narration 1', 'bar 1', 'words 2.1', 'scene shot-02 1', 'scene shot-02 2', 'scene shot-02 3', 'post title', 'post hashtags']);
    expect(lines[0]).toMatchObject({ kind: 'caption', where: 'fill.json captions[0]', max: { latin: 20, cjk: 10 }, seconds: 1.5 });
    expect(lines[5]).toMatchObject({ kind: 'scene', where: 'project/scenes/shot-02.html', text: 'Mở đầu' });
  });

  it('asks each language its column, with the room it has; the source column is the source; merging keeps what is done', () => {
    const s1 = mergeSheet(undefined, lines, 'vi', ['vi', 'en', 'zh']);
    const first = s1.strings[0]!;
    expect(first.to.vi).toBe('Sản phẩm *mới*');
    expect(first.to.en).toBe('TODO tiếng Anh, tối đa 20 ký tự; giữ dấu *…* quanh từ được tô màu');
    expect(first.to.zh).toMatch(/^TODO tiếng Trung \(giản thể\), tối đa 10 ký tự/);
    expect(leftFor(s1, 'en')).toHaveLength(10);
    expect(leftFor(s1, 'vi')).toEqual([]);
    for (const s of s1.strings) s.to.en = `EN ${s.text}`;
    const changed = lines.map((l) => (l.id === 'caption 2' ? { ...l, text: 'Chỉ cần hai bước' } : l));
    const s2 = mergeSheet(s1, changed, 'vi', ['en', 'ko']);
    expect(s2.strings[0]?.to.en).toBe('EN Sản phẩm *mới*');
    expect(s2.strings[1]?.to.en).toBe('TODO bản gốc đã đổi (trước: EN Chỉ cần ba bước); tiếng Anh, tối đa 24 ký tự');
    expect(s2.strings[1]?.to.vi).toBe('Chỉ cần hai bước');
    expect(s2.strings[0]?.to.ko).toMatch(/^TODO tiếng Hàn/);
    expect(Object.keys(s2.strings[0]?.to ?? {})).toEqual(['vi', 'en', 'zh', 'ko']);
  });

  it('says what is longer than its room, which source words must be gone, and writes the fill of a language', () => {
    const sheet: Sheet = mergeSheet(undefined, lines, 'vi', ['en', 'zh']);
    for (const s of sheet.strings) {
      s.to.en = s.kind === 'post' && s.id === 'post hashtags' ? '#newproduct' : s.text === 'Sản phẩm *mới*' ? 'A *brand new* product that is too long' : `EN ${s.id} Popost`;
      s.to.zh = s.text === 'Sản phẩm *mới*' ? '*全新*产品' : `中文${s.id}`;
    }
    expect(tooLong(sheet, 'en')).toEqual(['caption 1: 36 ký tự, chỗ có 20']);
    expect(tooLong(sheet, 'zh')).toEqual([]);
    const words = sourceWords(sheet, 'en');
    expect(words).toContain('phẩm');
    expect(words).toContain('bước');
    expect(words).not.toContain('sanpham');
    const f = localFill(fill, sheet, 'zh', 'zf_001');
    expect(f.captions).toEqual(['*全新*产品', '中文caption 2']);
    expect(f.narration).toEqual(['中文narration 1']);
    expect(f.bar).toEqual(['中文bar 1']);
    expect((f.shots as { words?: string[] }[])[1]?.words).toEqual(['中文words 2.1']);
    expect(f.say).toBeUndefined();
    expect(f.voice).toBe('zf_001');
    expect(localFill(fill, sheet, 'vi').say).toEqual(fill.say);
  });
});

/** A finished remake as rk make leaves it (the files rk localize reads). */
const finished = (o: { narration?: boolean; onCamera?: boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'rk-loc-'));
  mkdirSync(join(dir, 'template'));
  mkdirSync(join(dir, 'project/scenes'), { recursive: true });
  mkdirSync(join(dir, 'project/assets'), { recursive: true });
  mkdirSync(join(dir, 'project/.studio'), { recursive: true });
  writeFileSync(join(dir, 'template/template.json'), JSON.stringify({ canvas: { width: 1080, height: 1920, fps: 30 }, shots: [{ frames: 60 }, { frames: 60 }] }));
  writeFileSync(join(dir, 'fill.json'), JSON.stringify({ shots: [{ footage: 'assets/clip-01.mp4' }, { scene: 'scenes/shot-02.html' }], captions: ['Sản phẩm mới', 'Chỉ cần ba bước'], ...(o.narration ? { narration: ['Sản phẩm mới.'] } : {}) }));
  writeFileSync(join(dir, 'project/scenes/shot-02.html'), '<!doctype html><html><body><h1>Ba bước đơn giản</h1></body></html>');
  writeFileSync(join(dir, 'project/assets/clip-01.mp4'), 'clip');
  writeFileSync(join(dir, 'project/.studio/state.json'), '{}');
  writeFileSync(join(dir, 'post.json'), JSON.stringify({ title: 'Ra mắt sản phẩm mới' }));
  writeFileSync(join(dir, 'remake.mp4'), 'mp4');
  if (o.onCamera) writeFileSync(join(dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'a person says hello', speech: { mode: 'native', language: 'vi', lines: [] } }]));
  return dir;
};

const fake = (calls: string[], answers: Record<string, Partial<RunResult>> = {}): Runner => async (args) => {
  calls.push(args.join(' '));
  const key = args.slice(0, 3).join(' ');
  if (key === 'video template show') return { code: 0, stdout: '', stderr: '', json: { slots: { captions: { lines: [{ seconds: 1, max: { latin: 18, cjk: 9 } }, { seconds: 2, max: { latin: 22, cjk: 11 } }] } } } };
  if (key === 'video render ' + (args[2] ?? '')) return { code: 0, stdout: '', stderr: '', json: { ok: true } };
  const a = answers[key] ?? {};
  if (args[1] === 'render') writeFileSync(args[args.indexOf('--out') + 1] as string, 'mp4');
  return { code: a.code ?? 0, stdout: a.stdout ?? '', stderr: '', json: a.json ?? { ok: true } };
};

const translate = (dir: string, langs: Record<string, (s: string) => string>) => {
  const sheet = JSON.parse(readFileSync(join(dir, 'localize/strings.json'), 'utf8')) as Sheet;
  for (const s of sheet.strings) for (const [lang, f] of Object.entries(langs)) s.to[lang] = f(s.text);
  writeFileSync(join(dir, 'localize/strings.json'), JSON.stringify(sheet));
};

describe('rk localize', () => {
  it('first writes the sheet and waits for the translation, building nothing', async () => {
    const dir = finished();
    const calls: string[] = [];
    const r = await localize(fake(calls), {}, { dir, langs: ['en', 'zh'] });
    expect(r).toMatchObject({ code: 1, strings: 4 });
    expect(r.langs.map((l) => [l.lang, l.stage, l.left?.length])).toEqual([['en', 'translate', 4], ['zh', 'translate', 4]]);
    expect(calls.filter((c) => c.startsWith('video template fill'))).toEqual([]);
    const sheet = JSON.parse(readFileSync(join(dir, 'localize/strings.json'), 'utf8')) as Sheet;
    expect(sheet.strings.map((s) => s.id)).toEqual(['caption 1', 'caption 2', 'scene shot-02 1', 'post title']);
    expect(sheet.strings[0]?.max).toEqual({ latin: 18, cjk: 9 });
    expect(existsSync(r.page as string)).toBe(true);
  });

  it('then builds each translated language from a copy, its scenes and post in that language, and exports it', async () => {
    const dir = finished();
    const calls: string[] = [];
    await localize(fake(calls), {}, { dir, langs: ['en', 'zh'] });
    translate(dir, { en: (s) => ({ 'Sản phẩm mới': 'New product', 'Chỉ cần ba bước': 'Just three steps', 'Ba bước đơn giản': 'Three simple steps', 'Ra mắt sản phẩm mới': 'Launching a new product' })[s] ?? s });
    const exports: { project?: string; post?: unknown; sourceWords?: { words: readonly string[] } }[] = [];
    const exporter = async (_r: Runner, _e: NodeJS.ProcessEnv, o: Parameters<typeof import('../src/export').exportVideo>[2]): Promise<ExportResult> => {
      exports.push(o);
      return { ok: true, code: 0, platforms: [{ platform: 'tiktok', folder: join(o.out as string, 'tiktok'), checks: [{ level: 'warning', id: 'untranslated', message: 'chữ của bản gốc (vi) còn trên màn hình: bước' }], files: [] }], shared: [] };
    };
    // the screen recording made again in English
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({ shots: [{ index: 0, source: 'clip', file: 'assets/clip-01.mp4' }, { index: 1, source: 'capture', file: 'assets/capture-02.mp4' }] }));
    writeFileSync(join(dir, 'project/assets/capture-02.mp4'), 'vi capture');
    mkdirSync(join(dir, 'localize/en/assets'), { recursive: true });
    writeFileSync(join(dir, 'localize/en/assets/capture-02.mp4'), 'en capture');
    const r = await localize(fake(calls), {}, { dir, langs: ['en', 'zh'], exportVideo: exporter });
    expect(r.notes.some((n) => n.includes('1 cảnh quay màn hình (assets/capture-02.mp4)'))).toBe(true);
    expect(readFileSync(join(dir, 'localize/en/project/assets/capture-02.mp4'), 'utf8')).toBe('en capture');
    expect(readFileSync(join(dir, 'project/assets/capture-02.mp4'), 'utf8')).toBe('vi capture');
    expect(r.langs[0]?.footage).toEqual(['capture-02.mp4']);
    expect(r.langs.map((l) => l.stage)).toEqual(['rendered', 'translate']);
    const en = r.langs[0]!;
    expect(en).toMatchObject({ video: join(dir, 'localize/en/remake.en.mp4'), scenes: 1, warnings: ['chữ của bản gốc (vi) còn trên màn hình: bước'] });
    expect(JSON.parse(readFileSync(join(dir, 'localize/en/fill.json'), 'utf8')).captions).toEqual(['New product', 'Just three steps']);
    expect(readFileSync(join(dir, 'localize/en/project/scenes/shot-02.html'), 'utf8')).toContain('<h1>Three simple steps</h1>');
    expect(readFileSync(join(dir, 'project/scenes/shot-02.html'), 'utf8')).toContain('Ba bước đơn giản');
    expect(existsSync(join(dir, 'localize/en/project/assets/clip-01.mp4'))).toBe(true);
    expect(existsSync(join(dir, 'localize/en/project/.studio'))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'localize/en/post.json'), 'utf8'))).toEqual({ title: 'Launching a new product' });
    const fillCall = calls.find((c) => c.startsWith('video template fill'));
    expect(fillCall).toContain(`--fill ${join(dir, 'localize/en/fill.json')} --out ${join(dir, 'localize/en/project')}`);
    expect(fillCall).not.toContain('--speak');
    expect(calls.find((c) => c.startsWith('video render'))).toContain(`--out ${join(dir, 'localize/en/remake.en.mp4')}`);
    expect(exports[0]).toMatchObject({ project: join(dir, 'localize/en/project'), post: { title: 'Launching a new product' } });
    expect(exports[0]?.sourceWords?.words).toContain('phẩm');
    const page = readFileSync(r.page as string, 'utf8');
    expect(page).toContain('en/remake.en.mp4');
    expect(page).toContain('../remake.mp4');
    expect(page).toContain('chờ dịch');
    expect(page).toContain('<th>tiếng Việt</th><th>tiếng Anh</th><th>tiếng Trung (giản thể)</th>');
  });

  it('speaks each language when the remake has a voice: refuses without a voice name, prices a popost voice', async () => {
    const dir = finished({ narration: true, onCamera: true });
    await localize(fake([]), {}, { dir, langs: ['en'] });
    translate(dir, { en: (s) => `EN ${s}` });
    const noVoice = await localize(fake([]), {}, { dir, langs: ['en'], export: false });
    expect(noVoice.langs[0]).toMatchObject({ stage: 'failed', error: expect.stringContaining('--voice en=') });
    expect(noVoice.notes.some((n) => n.includes('người nói trước ống kính'))).toBe(true);
    const calls: string[] = [];
    const priced = await localize(fake(calls, { 'video template fill': { code: 3, stdout: '{"confirm":{"credits":2}}' } }), {}, { dir, langs: ['en'], voices: { en: 'af_heart' }, export: false });
    expect(priced).toMatchObject({ code: 3 });
    expect(priced.langs[0]?.stage).toBe('price');
    expect(calls.find((c) => c.startsWith('video template fill'))).toMatch(/--speak --keep-length$/);
    expect(JSON.parse(readFileSync(join(dir, 'localize/en/fill.json'), 'utf8'))).toMatchObject({ voice: 'af_heart', narration: ['EN Sản phẩm mới.'] });
    const paid: string[] = [];
    const done = await localize(fake(paid), {}, { dir, langs: ['en'], voices: { en: 'af_heart' }, confirm: true, maxCredits: 2, export: false });
    expect(done.langs[0]?.stage).toBe('rendered');
    expect(paid.find((c) => c.startsWith('video template fill'))).toContain('--speak --keep-length --confirm --max-credits 2');
  });

  it('refuses an unfinished remake and a missing --lang; the CLI checks its flags', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'rk-loc-'));
    expect((await localize(fake([]), {}, { dir: empty, langs: ['en'] })).error).toContain('rk make');
    const dir = finished();
    writeFileSync(join(dir, 'fill.json'), JSON.stringify({ shots: [], captions: ['TODO'] }));
    expect((await localize(fake([]), {}, { dir, langs: ['en'] })).error).toContain('TODO');
    const out: string[] = [];
    const io: Io = { out: (s) => out.push(s), err: (s) => out.push(s), env: {}, run: fake([]), nodeVersion: 'v22.12.0' };
    expect(await main(['localize', dir], io)).toBe(2);
    expect(await main(['localize', dir, '--lang', 'en', '--voice', 'nonsense'], io)).toBe(2);
    expect(await main(['localize', dir, '--lang', 'en', '--max-credits', 'many'], io)).toBe(2);
    const ok = finished();
    const out2: string[] = [];
    expect(await main(['localize', ok, '--lang', 'en,zh'], { ...io, out: (s) => out2.push(s) })).toBe(1);
    expect(out2.join('')).toContain('tiếng Anh (en): chờ dịch, còn 4 dòng');
  });
});

const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');
const fakeGen = `node ${join(packageRoot(), 'adapters/gen-fake/gen-fake.mjs')}`;
const fakeTts = `node ${join(packageRoot(), 'adapters/tts-fake/tts-fake.mjs')}`;

/** The demo template planned and filled in Vietnamese, its scenes designed with a title; the clip made by the stand-in generator, or the user's own footage. */
const demoRemake = async (env: NodeJS.ProcessEnv, o: { ownFootage?: boolean } = {}): Promise<string> => {
  const dir = mkdtempSync(join(tmpdir(), 'rk-loc-real-'));
  cpSync(demo, join(dir, 'template'), { recursive: true });
  expect((await plan(runPopost, env, { dir, template: 'template' })).ok).toBe(true);
  const fill = JSON.parse(readFileSync(join(dir, 'fill.draft.json'), 'utf8')) as { shots: { scene?: string }[]; captions: string[]; note?: string };
  fill.captions = ['Sản phẩm mới', 'Chỉ cần ba bước', 'Bước một: chọn mẫu', 'Bước hai: đổi chữ', 'Theo dõi để xem tiếp'];
  delete fill.note;
  writeFileSync(join(dir, 'fill.json'), JSON.stringify(fill));
  for (const s of fill.shots) if (s.scene) writeFileSync(join(dir, 'project', s.scene), '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:360px;height:640px;overflow:hidden;background:#264653}h1{position:absolute;top:200px;width:100%;text-align:center;color:#fff;font:700 34px sans-serif}</style></head><body><h1>Ba bước đơn giản</h1></body></html>');
  if (o.ownFootage) {
    mkdirSync(join(dir, 'project/assets'), { recursive: true });
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x6d597a:s=720x1280:r=24:d=4', '-pix_fmt', 'yuv420p', join(dir, 'project/assets/clip-01.mp4')]);
    expect((await make(runPopost, env, { dir })).stage).toBe('rendered');
    return dir;
  }
  expect((await make(runPopost, env, { dir })).stage).toBe('requests');
  const req = JSON.parse(readFileSync(join(dir, 'requests.draft.json'), 'utf8')) as { prompt: string }[];
  for (const q of req) q.prompt = 'Bàn tay đặt sản phẩm lên bàn gỗ';
  writeFileSync(join(dir, 'requests.json'), JSON.stringify(req));
  expect((await make(runPopost, env, { dir, lang: 'vi' })).stage).toBe('inputs');
  const done = await make(runPopost, env, { dir, agreed: 'đồng ý (bộ sinh giả, 0 credits)', confirm: true, maxCredits: 0 });
  expect(done.error).toBeUndefined();
  return dir;
};

describe.skipIf(!hasPopost() || !existsSync(demo) || !hasMediaTools())('rk localize with popost on the demo template', () => {
  it('a finished remake in Vietnamese, then English and Chinese from the same clip', async () => {
    const env = { ...process.env, POPOST_GEN_CMD: fakeGen };
    const dir = await demoRemake(env);
    writeFileSync(join(dir, 'post.json'), JSON.stringify({ title: 'Ra mắt sản phẩm mới', hashtags: '#sanphammoi' }));

    const first = await localize(runPopost, env, { dir, langs: ['en', 'zh'], export: false });
    expect(first.langs.every((l) => l.stage === 'translate')).toBe(true);
    const EN: Record<string, string> = { 'Sản phẩm mới': 'New product', 'Chỉ cần ba bước': 'Just three steps', 'Bước một: chọn mẫu': 'Step one: pick a format', 'Bước hai: đổi chữ': 'Step two: new words', 'Theo dõi để xem tiếp': 'Follow for more', 'Ba bước đơn giản': 'Three simple steps', 'Ra mắt sản phẩm mới': 'Launching a new product', '#sanphammoi': '#newproduct' };
    const ZH: Record<string, string> = { 'Sản phẩm mới': '全新产品', 'Chỉ cần ba bước': '只需三步', 'Bước một: chọn mẫu': '第一步：选模板', 'Bước hai: đổi chữ': '第二步：换文字', 'Theo dõi để xem tiếp': '关注看更多', 'Ba bước đơn giản': '简单三步', 'Ra mắt sản phẩm mới': '新品上市', '#sanphammoi': '#新品' };
    translate(dir, { en: (s) => EN[s] ?? s, zh: (s) => ZH[s] ?? s });
    const r = await localize(runPopost, env, { dir, langs: ['en', 'zh'] });
    for (const l of r.langs) expect(l.error, l.lang).toBeUndefined();
    expect(r.langs.map((l) => l.stage)).toEqual(['rendered', 'rendered']);
    const seconds = (f: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
    const original = seconds(join(dir, 'remake.mp4'));
    for (const lang of ['en', 'zh']) expect(Math.abs(seconds(join(dir, `localize/${lang}/remake.${lang}.mp4`)) - original)).toBeLessThan(0.2);
    const srt = readFileSync(join(dir, 'localize/zh/export/tiktok/captions.srt'), 'utf8');
    expect(srt).toContain('只需三步');
    expect(readFileSync(join(dir, 'localize/en/export/tiktok/post.md'), 'utf8')).toContain('Tiêu đề / dòng đầu: Launching a new product');
    expect(readFileSync(join(dir, 'localize/zh/project/scenes/shot-02.html'), 'utf8')).toContain('简单三步');
    // the text reader reads each version in its own language: the Chinese lines are found (and checked for the safe area)
    if (ocrAdapter().built) {
      const checks = JSON.parse(readFileSync(join(dir, 'localize/zh/export/tiktok/checks.json'), 'utf8')) as { checks: { id: string; message: string }[] };
      expect(checks.checks.some((c) => c.id === 'safe-area' && /[\u4e00-\u9fff]/.test(c.message))).toBe(true);
      expect(checks.checks.some((c) => c.id === 'untranslated')).toBe(false);
    }
  }, 300_000);

  it('speaks a version in its language where the footage is not an AI clip (stand-in speaker), keeping the timing', async () => {
    const env = { ...process.env, POPOST_GEN_CMD: fakeGen, POPOST_TTS_CMD: fakeTts };
    const dir = await demoRemake(env, { ownFootage: true });
    await localize(runPopost, env, { dir, langs: ['zh'], export: false });
    translate(dir, { zh: (s) => ({ 'Sản phẩm mới': '全新产品', 'Chỉ cần ba bước': '只需三步', 'Bước một: chọn mẫu': '第一步选模板', 'Bước hai: đổi chữ': '第二步换文字', 'Theo dõi để xem tiếp': '关注看更多', 'Ba bước đơn giản': '简单三步' })[s] ?? s });
    // a reference without a voice-over: popost speaks only when the user asked
    const r = await localize(runPopost, env, { dir, langs: ['zh'], speak: true, voices: { zh: 'gia' }, voiceAsked: 'Thêm giọng đọc tiếng Trung', export: false });
    expect(r.langs[0]?.error).toBeUndefined();
    expect(r.langs[0]?.stage).toBe('rendered');
    const video = join(dir, 'localize/zh/remake.zh.mp4');
    const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', video]).toString();
    expect(streams).toContain('audio');
    const seconds = (f: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
    expect(Math.abs(seconds(video) / seconds(join(dir, 'remake.mp4')) - 1)).toBeLessThan(0.1);
  }, 300_000);
});
