/**
 * `rk localize [work-dir] --lang en,zh [--from vi] [--speak] [--voice en=NAME,zh=NAME] [--confirm --max-credits N]`
 * (P3-6): one finished remake in other languages, every clip and capture reused (no credits for the picture).
 *
 * 1. The words of the remake go into one sheet, localize/strings.json: the caption lines, the voice-over lines, the bar,
 *    the words laid on shots (fill.json), the text of the designed scenes (project/scenes/*.html) and the post's
 *    title, description and hashtags (post.json, when there is one). Each line has its place, its source text, the room
 *    the template gives it (characters, from popost video template show) and one TODO per language, for the agent to
 *    translate. Run again with more languages, it adds their columns and keeps what is translated; a source line that
 *    changed asks again.
 * 2. A language whose column has no TODO left is built in localize/<lang>/: fill.json with its words, a copy of the
 *    project with its scenes in that language, popost video template fill (with --speak when the remake has a voice,
 *    or when asked), sound effects, preflight, render (remake.<lang>.mp4), then rk export for each platform: captions.srt
 *    and post.md in that language, and a check that no word of the original language is still on screen.
 *
 * A voice comes from the speaker popost is set up with (POPOST_TTS_CMD, or a popost.ai voice, which is priced first:
 * exit 3 until --confirm --max-credits N). Words spoken by a person in a generated clip stay as they were made: the
 * sheet says so, and those clips would have to be made again in the other language.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { ocrAdapter } from './adapters';
import { todosLeft } from './draft';
import { exportVideo, leftoverWords, type ExportResult, type Post, type TextCue } from './export';
import { buildProject } from './make';
import { parseSlots } from './plan';
import type { Runner } from './popost';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): unknown => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as unknown) : undefined);

export const LANG_NAMES: Record<string, string> = {
  vi: 'tiếng Việt', en: 'tiếng Anh', zh: 'tiếng Trung (giản thể)', 'zh-tw': 'tiếng Trung (phồn thể)', ja: 'tiếng Nhật', ko: 'tiếng Hàn',
  th: 'tiếng Thái', id: 'tiếng Indonesia', ms: 'tiếng Mã Lai', es: 'tiếng Tây Ban Nha', fr: 'tiếng Pháp', de: 'tiếng Đức', pt: 'tiếng Bồ Đào Nha',
};
const CJK = new Set(['zh', 'zh-tw', 'ja', 'ko']);
/** The codes Apple's Vision reads a language by (the macOS text reader, adapters/ocr-vision). */
const VISION: Record<string, string> = { vi: 'vi-VN', en: 'en-US', zh: 'zh-Hans', 'zh-tw': 'zh-Hant', ja: 'ja-JP', ko: 'ko-KR', th: 'th-TH', id: 'id-ID', ms: 'ms-MY', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', pt: 'pt-BR' };
/** The languages the text reader reads a version in: its own first, then the original's (for what was left untranslated), then English. */
export const readerLangs = (lang: string, from: string): string => [...new Set([lang, from, 'en'].map((l) => VISION[l.toLowerCase()]).filter((x): x is string => !!x))].join(',');
export const isCjk = (lang: string): boolean => CJK.has(lang.toLowerCase());
export const langName = (lang: string): string => LANG_NAMES[lang.toLowerCase()] ?? lang;

export type StringKind = 'caption' | 'narration' | 'bar' | 'words' | 'scene' | 'post';

export interface LocalString {
  readonly id: string;
  readonly kind: StringKind;
  /** where it is, for people: fill.json captions[2], project/scenes/shot-02.html, post.json title */
  readonly where: string;
  text: string;
  readonly max?: { readonly latin: number; readonly cjk: number };
  readonly seconds?: number;
  /** the translation for each language; a value starting with TODO is still to write */
  to: Record<string, string>;
}

export interface Sheet {
  readonly version: 1;
  from: string;
  readonly note: string;
  strings: LocalString[];
}

// ---------------------------------------------------------------- scenes

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
const decode = (s: string): string => s.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e: string) => ENTITIES[e] as string);
const encode = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const norm = (s: string): string => decode(s).replace(/\s+/g, ' ').trim();

/** Splits a page into the parts whose text is shown (outside script, style, comments and the head) and the rest. */
const shownParts = (html: string): { text: string; shown: boolean }[] => {
  const start = html.search(/<body[\s>]/i);
  const head = start >= 0 ? html.slice(0, start) : '';
  const body = start >= 0 ? html.slice(start) : html;
  const parts: { text: string; shown: boolean }[] = head ? [{ text: head, shown: false }] : [];
  let last = 0;
  for (const m of body.matchAll(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi)) {
    parts.push({ text: body.slice(last, m.index), shown: true }, { text: m[0], shown: false });
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push({ text: body.slice(last), shown: true });
  return parts;
};

/** The texts a scene page shows, in order, each once. */
export const sceneTexts = (html: string): string[] => {
  const out: string[] = [];
  for (const p of shownParts(html).filter((x) => x.shown)) {
    for (const m of `>${p.text}<`.matchAll(/>([^<>]+)</g)) {
      const t = norm(m[1] as string);
      if (t && /\p{L}/u.test(t) && !out.includes(t)) out.push(t);
    }
  }
  return out;
};

/** The page with each shown text that has a translation replaced by it (the spacing around it kept). */
export const translateScene = (html: string, map: ReadonlyMap<string, string>): { html: string; replaced: number } => {
  let replaced = 0;
  const out = shownParts(html).map((p) => {
    if (!p.shown) return p.text;
    return p.text.replace(/>([^<>]+)</g, (whole, inner: string) => {
      const to = map.get(norm(inner));
      if (to === undefined) return whole;
      replaced++;
      const lead = /^\s*/.exec(inner)?.[0] ?? '';
      const trail = /\s*$/.exec(inner)?.[0] ?? '';
      return `>${lead}${encode(to)}${trail}<`;
    }).replace(/^([^<>]+)</, (whole, inner: string) => {
      // text right after <body ...> sits at the start of a part
      const to = map.get(norm(inner));
      if (to === undefined || !/\p{L}/u.test(inner)) return whole;
      replaced++;
      return `${/^\s*/.exec(inner)?.[0] ?? ''}${encode(to)}${/\s*$/.exec(inner)?.[0] ?? ''}<`;
    });
  });
  return { html: out.join(''), replaced };
};

// ---------------------------------------------------------------- the sheet

export interface Source {
  readonly fill: Json;
  /** project/scenes/<file> → its html */
  readonly scenes: ReadonlyMap<string, string>;
  readonly post?: Post;
  /** caption room from the template's slots */
  readonly slots?: ReturnType<typeof parseSlots>;
}

/** Every line of words in a remake, with its place and room. */
export const extract = (src: Source): Omit<LocalString, 'to'>[] => {
  const out: Omit<LocalString, 'to'>[] = [];
  const f = src.fill;
  const lines = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : '')) : []);
  lines(f.captions).forEach((t, i) => {
    if (!t.trim()) return;
    const slot = src.slots?.captions[i];
    out.push({ id: `caption ${i + 1}`, kind: 'caption', where: `fill.json captions[${i}]`, text: t, ...(slot && (slot.latin || slot.cjk) ? { max: { latin: slot.latin, cjk: slot.cjk } } : {}), ...(slot?.seconds ? { seconds: slot.seconds } : {}) });
  });
  lines(f.narration).forEach((t, i) => t.trim() && out.push({ id: `narration ${i + 1}`, kind: 'narration', where: `fill.json narration[${i}]`, text: t }));
  lines(f.bar).forEach((t, i) => t.trim() && out.push({ id: `bar ${i + 1}`, kind: 'bar', where: `fill.json bar[${i}]`, text: t }));
  (Array.isArray(f.shots) ? f.shots : []).forEach((s, k) => {
    if (!isObj(s)) return;
    lines(s.words).forEach((t, j) => t.trim() && out.push({ id: `words ${k + 1}.${j + 1}`, kind: 'words', where: `fill.json shots[${k}].words[${j}]`, text: t }));
  });
  for (const [file, html] of src.scenes) sceneTexts(html).forEach((t, i) => out.push({ id: `scene ${basename(file, '.html')} ${i + 1}`, kind: 'scene', where: `project/${file}`, text: t }));
  for (const key of ['title', 'description', 'hashtags'] as const) {
    const t = src.post?.[key];
    if (t?.trim()) out.push({ id: `post ${key}`, kind: 'post', where: `post.json ${key}`, text: t });
  }
  return out;
};

const todoFor = (s: Omit<LocalString, 'to'>, lang: string): string => {
  const room = s.max ? (isCjk(lang) ? s.max.cjk : s.max.latin) : 0;
  const keep = s.kind === 'caption' && /\*[^*]+\*/.test(s.text) ? '; giữ dấu *…* quanh từ được tô màu' : '';
  const hint = s.id === 'post hashtags' ? '; hashtag hợp với thị trường đó' : s.kind === 'narration' ? '; câu đọc liền, tự nhiên khi nói' : '';
  return `TODO ${langName(lang)}${room ? `, tối đa ${room} ký tự` : ''}${keep}${hint}`;
};

/**
 * The sheet brought up to date: new lines added, lines gone dropped, a changed source line asked again, the columns
 * of new languages added; the source language's own column is the source text.
 */
export const mergeSheet = (old: Sheet | undefined, lines: readonly Omit<LocalString, 'to'>[], from: string, langs: readonly string[]): Sheet => {
  const prev = new Map((old?.strings ?? []).map((s) => [s.id, s]));
  const strings = lines.map((l) => {
    const was = prev.get(l.id);
    const changed = !!was && was.text !== l.text;
    const to: Record<string, string> = {};
    const all = [...new Set([...Object.keys(was?.to ?? {}), ...langs])];
    for (const lang of all) {
      if (lang === from) to[lang] = l.text;
      else if (was?.to[lang] !== undefined && !changed) to[lang] = was.to[lang] as string;
      else to[lang] = changed && was?.to[lang] && !/^\s*TODO\b/.test(was.to[lang] as string) ? `TODO bản gốc đã đổi (trước: ${was.to[lang]}); ${todoFor(l, lang).slice(5)}` : todoFor(l, lang);
    }
    return { ...l, to };
  });
  return {
    version: 1,
    from,
    note: 'Dịch cột của từng ngôn ngữ (thay mỗi giá trị TODO). Giữ đúng số dòng và ý của từng dòng; dòng chữ (caption) vừa chỗ của nó (tối đa ký tự); lời dẫn (narration) là câu đọc liền; scene là chữ trên đồ hoạ. Lưu file rồi chạy lại rk localize.',
    strings,
  };
};

export const leftFor = (sheet: Sheet, lang: string): string[] => sheet.strings.flatMap((s) => todosLeft(s.to[lang] ?? 'TODO').map(() => `${s.id} (${s.where})`));

/** Lines longer than their room in a language: popost may shrink or wrap them; better shortened. */
export const tooLong = (sheet: Sheet, lang: string): string[] =>
  sheet.strings.flatMap((s) => {
    const t = s.to[lang];
    if (!s.max || !t || /^\s*TODO\b/.test(t)) return [];
    const room = isCjk(lang) ? s.max.cjk : s.max.latin;
    const n = [...t.replace(/\*/g, '')].length;
    return room && n > room ? [`${s.id}: ${n} ký tự, chỗ có ${room}`] : [];
  });

/** The source language's words that should not be on screen in a translated version (brand words kept in it are not). */
export const sourceWords = (sheet: Sheet, lang: string): string[] => {
  const split = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => [...w].length >= 3 && /\p{L}/u.test(w));
  const kept = new Set(sheet.strings.flatMap((s) => split(s.to[lang] ?? '')));
  return [...new Set(sheet.strings.filter((s) => s.kind !== 'post').flatMap((s) => split(s.text)))].filter((w) => !kept.has(w));
};

/** fill.json in a language: its lines replaced; pronunciation hints of the source language dropped; its voice. */
export const localFill = (fill: Json, sheet: Sheet, lang: string, voice?: string): Json => {
  const by = new Map(sheet.strings.map((s) => [s.where, s.to[lang] ?? s.text]));
  const swap = (v: unknown, path: string): unknown => (Array.isArray(v) ? v.map((x, i) => (typeof x === 'string' && by.has(`${path}[${i}]`) ? by.get(`${path}[${i}]`) : x)) : v);
  const out: Json = JSON.parse(JSON.stringify(fill)) as Json;
  if (out.captions) out.captions = swap(out.captions, 'fill.json captions');
  if (out.narration) out.narration = swap(out.narration, 'fill.json narration');
  if (out.bar) out.bar = swap(out.bar, 'fill.json bar');
  if (Array.isArray(out.shots)) out.shots = out.shots.map((s, k) => (isObj(s) && Array.isArray(s.words) ? { ...s, words: swap(s.words, `fill.json shots[${k}].words`) } : s));
  if (lang !== sheet.from) delete out.say;
  if (voice) out.voice = voice;
  return out;
};

/**
 * Words of the original language still on screen, read in that language. A reader set to another script (Chinese)
 * skips Vietnamese lines, so a version in a language of another script gets this second reading; null: no reader here.
 */
export const leftInSource = async (run: Runner, env: NodeJS.ProcessEnv, video: string, from: string, words: readonly string[]): Promise<string[] | null> => {
  const childEnv: NodeJS.ProcessEnv = { ...env, RK_OCR_LANGS: readerLangs(from, from) };
  const ocr = ocrAdapter();
  if (!childEnv.POPOST_OCR_CMD && ocr.built && ocr.path) childEnv.POPOST_OCR_CMD = ocr.path;
  if (!childEnv.POPOST_OCR_CMD || !words.length) return null;
  childEnv.POPOST_OCR_JOBS ??= '4';
  const out = join(mkdtempSync(join(tmpdir(), 'rk-localize-')), 'text.json');
  const r = await run(['video', 'text', video, '--out', out], { env: childEnv, timeoutMs: 900_000 });
  if (r.code !== 0 || !existsSync(out)) return null;
  const t = readJson(out);
  const cues: TextCue[] = (isObj(t) && Array.isArray(t.cues) ? t.cues.filter(isObj) : []).map((c) => ({ text: String(c.text ?? ''), start: Number(c.start) || 0, end: Number(c.end) || 0, box: Array.isArray(c.box) ? c.box.map(Number) : [], samples: Number(c.samples) || 0, role: String(c.role ?? '') }));
  return leftoverWords(cues, new Set(words.map((w) => w.toLowerCase())));
};

// ---------------------------------------------------------------- the command

export interface LocalizeOptions {
  readonly dir: string;
  readonly langs: readonly string[];
  readonly from?: string;
  /** speak the lines in each language (also when the remake's fill has no voice) */
  readonly speak?: boolean;
  /** lang → the voice name the speaker understands */
  readonly voices?: Readonly<Record<string, string>>;
  /**
   * the user's own words asking for a voice-over when the reference had none: popost speaks a video only when its
   * reference was narrated, or the user asked (template fill --voice-asked)
   */
  readonly voiceAsked?: string;
  readonly confirm?: boolean;
  readonly maxCredits?: number;
  /** false: no rk export folders */
  readonly export?: boolean;
  readonly exportVideo?: typeof exportVideo;
}

export interface LangResult {
  readonly lang: string;
  readonly stage: 'translate' | 'rendered' | 'price' | 'failed';
  readonly left?: readonly string[];
  readonly long?: readonly string[];
  readonly video?: string;
  readonly scenes?: number;
  /** files of localize/<lang>/assets/ put in place of the original's (footage made again in the language) */
  readonly footage?: readonly string[];
  readonly exported?: readonly string[];
  readonly warnings?: readonly string[];
  readonly error?: string;
  readonly summary?: string;
}

export interface LocalizeResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly sheet?: string;
  readonly strings?: number;
  readonly langs: readonly LangResult[];
  readonly page?: string;
  readonly notes: readonly string[];
  readonly next: readonly string[];
}

const scenesOf = (work: string, fill: Json): Map<string, string> => {
  const files = new Set<string>();
  for (const s of Array.isArray(fill.shots) ? fill.shots : []) if (isObj(s) && typeof s.scene === 'string') files.add(s.scene);
  const dir = join(work, 'project', 'scenes');
  if (existsSync(dir)) for (const f of readdirSync(dir).filter((n) => n.endsWith('.html'))) files.add(`scenes/${f}`);
  const out = new Map<string, string>();
  for (const f of [...files].sort()) {
    const p = join(work, 'project', f);
    if (existsSync(p)) out.set(f, readFileSync(p, 'utf8'));
  }
  return out;
};

/** The screen recordings of the plan: the interface in them is in the original language. */
const capturesOf = (work: string): string[] => {
  const p = readJson(join(work, 'plan.json'));
  return (isObj(p) && Array.isArray(p.shots) ? p.shots.filter(isObj) : []).filter((s) => s.source === 'capture' && typeof s.file === 'string').map((s) => String(s.file));
};

/** Spoken by a person in a generated clip: the clip keeps the words it was made with. */
const onCamera = (work: string): string[] => {
  const req = readJson(join(work, 'requests.json'));
  return (Array.isArray(req) ? req.filter(isObj) : []).filter((r) => isObj(r.speech)).map((r) => String(r.file));
};

export const localize = async (run: Runner, env: NodeJS.ProcessEnv, o: LocalizeOptions): Promise<LocalizeResult> => {
  const work = resolve(o.dir);
  const from = (o.from ?? 'vi').toLowerCase();
  const langs = [...new Set(o.langs.map((l) => l.trim().toLowerCase()).filter(Boolean))];
  const fillPath = join(work, 'fill.json');
  const fill = readJson(fillPath);
  if (!isObj(fill) || !existsSync(join(work, 'template', 'template.json'))) return { ok: false, code: 1, error: `${work} chưa có fill.json hoặc template/: rk localize dùng một remake đã làm xong (rk make)`, langs: [], notes: [], next: [] };
  if (!langs.length) return { ok: false, code: 2, error: 'cần --lang, ví dụ --lang en,zh', langs: [], notes: [], next: [] };
  const left = todosLeft(fill);
  if (left.length) return { ok: false, code: 1, error: `fill.json còn ${left.length} chỗ TODO: làm xong bản gốc trước`, langs: [], notes: [], next: [] };

  const show = await run(['video', 'template', 'show', join(work, 'template')], { env });
  const slots = show.code === 0 ? parseSlots(show.json) : undefined;
  const scenes = scenesOf(work, fill);
  const post = readJson(join(work, 'post.json')) as Post | undefined;
  const lines = extract({ fill, scenes, ...(isObj(post) ? { post } : {}), ...(slots ? { slots } : {}) });
  const root = join(work, 'localize');
  mkdirSync(root, { recursive: true });
  const sheetPath = join(root, 'strings.json');
  const old = readJson(sheetPath) as Sheet | undefined;
  const sheet = mergeSheet(old && old.from === from ? old : undefined, lines, from, langs);
  writeFileSync(sheetPath, JSON.stringify(sheet, null, 2));

  const voiced = o.speak === true || Array.isArray(fill.narration) || typeof fill.voice === 'string';
  const notes: string[] = [];
  const tpl = readJson(join(work, 'template', 'template.json'));
  const kinds = isObj(tpl) && isObj(tpl.speech) && Array.isArray(tpl.speech.kinds) ? tpl.speech.kinds.map(String) : [];
  const narrated = kinds.includes('narration');
  if (narrated && !voiced) notes.push(`video mẫu có lời dẫn mà remake chưa có giọng: --speak --voice ${langs.map((l) => `${l}=<tên giọng>`).join(',')} để mỗi bản đọc lời dẫn bằng ngôn ngữ của nó (thêm ${from} vào --lang để bản gốc cũng có giọng)`);
  if (voiced && !narrated && !o.voiceAsked) notes.push('video mẫu không có lời dẫn: popost chỉ lồng tiếng khi người dùng yêu cầu, --voice-asked "<lời của họ>"');
  const spoken = onCamera(work);
  const captures = capturesOf(work);
  if (captures.length) notes.push(`${captures.length} cảnh quay màn hình (${captures.join(', ')}): giao diện trong đó vẫn là ${langName(from)}; quay lại bằng ngôn ngữ kia (popost video capture ... --out localize/<lang>/${captures[0]}) rồi chạy lại rk localize: file trong localize/<lang>/assets/ thay file cùng tên của bản gốc`);
  if (spoken.length) notes.push(`${spoken.length} clip có người nói trước ống kính (${spoken.join(', ')}): lời trong clip giữ nguyên tiếng đã sinh; muốn đổi phải sinh lại clip bằng ngôn ngữ kia (tốn credits)`);
  if (voiced) notes.push(`có giọng đọc: mỗi ngôn ngữ đọc lại bằng giọng của nó (--voice ${langs.map((l) => `${l}=<tên giọng>`).join(',')}); giọng do POPOST_TTS_CMD hoặc popost.ai cung cấp`);

  const results: LangResult[] = [];
  const doExport = o.export !== false;
  const exporter = o.exportVideo ?? exportVideo;
  for (const lang of langs) {
    const todo = leftFor(sheet, lang);
    const long = tooLong(sheet, lang);
    if (todo.length) {
      results.push({ lang, stage: 'translate', left: todo, ...(long.length ? { long } : {}) });
      continue;
    }
    const out = join(root, lang);
    const project = join(out, 'project');
    mkdirSync(out, { recursive: true });
    // the project copied with its footage, without the studio's and the cache's state; its scenes in the language
    cpSync(join(work, 'project'), project, { recursive: true, filter: (src) => !/[\\/]\.(cache|studio)([\\/]|$)/.test(relative(work, src)) });
    // footage made again in this language (a screen recording of the interface in it) replaces the original's
    const own = join(out, 'assets');
    const swapped = existsSync(own) ? readdirSync(own, { recursive: true }).map(String).filter((f) => !f.startsWith('.')) : [];
    if (swapped.length) cpSync(own, join(project, 'assets'), { recursive: true });
    const byText = new Map(sheet.strings.filter((s) => s.kind === 'scene').map((s) => [`${s.where}\u0000${s.text}`, s.to[lang] ?? s.text]));
    let replacedScenes = 0;
    for (const [file, html] of scenes) {
      const map = new Map<string, string>();
      for (const t of sceneTexts(html)) {
        const to = byText.get(`project/${file}\u0000${t}`);
        if (to !== undefined) map.set(t, to);
      }
      const r = translateScene(html, map);
      replacedScenes += r.replaced;
      writeFileSync(join(project, file), r.html);
    }
    const localFillPath = join(out, 'fill.json');
    const lf = localFill(fill, sheet, lang, o.voices?.[lang]);
    writeFileSync(localFillPath, JSON.stringify(lf, null, 2));
    const postL = sheet.strings.filter((s) => s.kind === 'post');
    const localPost: Post | undefined = postL.length ? Object.fromEntries(postL.map((s) => [s.id.replace('post ', ''), s.to[lang] ?? s.text])) : undefined;
    if (localPost) writeFileSync(join(out, 'post.json'), JSON.stringify(localPost, null, 2));
    if (voiced && !lf.voice) {
      results.push({ lang, stage: 'failed', error: `cần giọng ${langName(lang)}: --voice ${lang}=<tên giọng mà bộ đọc hiểu>` });
      continue;
    }
    // the version keeps the original's timing: a beat whose line is shorter in this language keeps its length
    const fillArgs = voiced ? ['--speak', '--keep-length', ...(o.voiceAsked ? ['--voice-asked', o.voiceAsked] : []), ...(o.confirm && o.maxCredits !== undefined ? ['--confirm', '--max-credits', String(o.maxCredits)] : [])] : [];
    const video = join(out, `remake.${lang}.mp4`);
    const built = await buildProject(run, env, { dir: work, project, fill: localFillPath, out: video, fillArgs });
    if (built.code === 3) {
      results.push({ lang, stage: 'price', error: built.error, ...(built.summary ? { summary: built.summary } : {}) });
      continue;
    }
    if (!built.ok) {
      results.push({ lang, stage: 'failed', error: built.error, ...(built.left?.length ? { left: built.left } : {}) });
      continue;
    }
    let exported: string[] = [];
    let warnings: string[] = [];
    if (doExport) {
      const ex: ExportResult = await exporter(run, { ...env, RK_OCR_LANGS: env.RK_OCR_LANGS ?? readerLangs(lang, from) }, { video, dir: work, project, out: join(out, 'export'), ...(localPost ? { post: localPost } : {}), ...(lang !== from ? { sourceWords: { lang: from, words: sourceWords(sheet, lang) } } : {}) });
      exported = (ex.platforms ?? []).map((p) => p.folder);
      warnings = [...(ex.shared ?? []), ...(ex.platforms ?? []).flatMap((p) => p.checks)].filter((c) => c.level !== 'note').map((c) => c.message);
      if (lang !== from && isCjk(lang) !== isCjk(from)) {
        const left = await leftInSource(run, env, video, from, sourceWords(sheet, lang));
        if (left?.length) warnings.push(`chữ của bản gốc (${from}) còn trên màn hình: ${left.join(', ')} (chưa dịch trong scene, dòng chữ, hay nằm trong cảnh quay màn hình)`);
      }
    }
    results.push({ lang, stage: 'rendered', video, scenes: replacedScenes, ...(swapped.length ? { footage: swapped } : {}), ...(long.length ? { long } : {}), ...(exported.length ? { exported } : {}), ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}) });
  }
  const page = writeLocalizePage(root, sheet, results, existsSync(join(work, 'remake.mp4')) ? join(work, 'remake.mp4') : undefined);
  const waiting = results.filter((r) => r.stage === 'translate');
  const failed = results.filter((r) => r.stage === 'failed');
  const priced = results.filter((r) => r.stage === 'price');
  return {
    ok: !waiting.length && !failed.length && !priced.length,
    code: failed.length ? 1 : priced.length ? 3 : waiting.length ? 1 : 0,
    sheet: sheetPath,
    strings: sheet.strings.length,
    langs: results,
    page,
    notes,
    next: [
      ...(waiting.length ? [`Dịch ${waiting.map((r) => `${r.lang} (${r.left?.length} dòng)`).join(', ')} trong ${sheetPath}: thay mỗi TODO, rồi chạy lại rk localize ${o.dir} --lang ${langs.join(',')}`] : []),
      ...(priced.length ? ['Giọng popost.ai cần đồng ý giá: báo người dùng, rồi chạy lại với --confirm --max-credits N'] : []),
      ...(results.some((r) => r.stage === 'rendered') ? ['Xem từng bản (popost video look <video>) trước khi đăng: chữ dài hơn bản gốc có thể bị thu nhỏ hoặc xuống dòng'] : []),
    ],
  };
};

// ---------------------------------------------------------------- the page

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

export const localizeHtml = (root: string, sheet: Sheet, results: readonly LangResult[], original?: string): string => {
  const versions = [
    ...(original ? [{ lang: sheet.from, video: relative(root, original), stage: 'rendered' as const }] : []),
    ...results.filter((r) => r.lang !== sheet.from || !original).map((r) => ({ lang: r.lang, video: r.video ? relative(root, r.video) : undefined, stage: r.stage })),
  ];
  const langs = [sheet.from, ...versions.map((v) => v.lang).filter((l) => l !== sheet.from)];
  const cards = versions.map((v) => `<figure>${v.video ? `<video src="${esc(v.video)}#t=0.5" controls preload="metadata" playsinline></video>` : `<div class="empty">${esc(v.stage === 'translate' ? 'chờ dịch' : v.stage === 'price' ? 'chờ đồng ý giá giọng' : 'chưa dựng được')}</div>`}<figcaption>${esc(langName(v.lang))}</figcaption></figure>`).join('\n');
  const rows = sheet.strings.map((s) => `<tr><th>${esc(s.id)}</th>${langs.map((l) => `<td${/^\s*TODO\b/.test(s.to[l] ?? '') ? ' class="todo"' : ''}>${esc(s.to[l] ?? (l === sheet.from ? s.text : ''))}</td>`).join('')}</tr>`).join('\n');
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bản địa hoá</title>
<style>
:root{--page:#f9f9f9;--surface:#fff;--ink:#191919;--ink-2:#666;--line:#e7e7e7;--border:rgba(11,11,11,.1);--warn:#b54708;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink-2:#9c9c9c;--line:#303030;--border:rgba(255,255,255,.1);--warn:#f79009;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI","PingFang SC","Noto Sans CJK SC",sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px 40px}h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 10px}.sub{color:var(--ink-2)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px;margin-top:16px}
figure{margin:0;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:8px}figcaption{padding:6px 4px 2px;font-weight:600}
video,.empty{width:100%;aspect-ratio:9/16;border-radius:8px;background:#000;display:block}.empty{display:flex;align-items:center;justify-content:center;color:#ccc;background:#222}
.box{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px 16px;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid var(--line)}th{color:var(--ink-2);font-weight:500;white-space:nowrap}td.todo{color:var(--warn)}
</style></head><body><main>
<h1>Bản địa hoá</h1>
<p class="sub">${versions.length} bản · ${sheet.strings.length} dòng chữ · gốc: ${esc(langName(sheet.from))}</p>
<div class="grid">${cards}</div>
<h2>Các dòng chữ</h2>
<div class="box"><table><thead><tr><th>Dòng</th>${langs.map((l) => `<th>${esc(langName(l))}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
</main></body></html>
`;
};

export const writeLocalizePage = (root: string, sheet: Sheet, results: readonly LangResult[], original?: string): string => {
  const f = join(root, 'index.html');
  writeFileSync(f, localizeHtml(root, sheet, results, original));
  return f;
};
