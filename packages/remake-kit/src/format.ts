/**
 * `rk format` (P3-3): a library of formats. A format is the group of saved templates (popost video template save)
 * that share a structure signature: how many shots, how many caption lines, the layout of the frame and how the text
 * appears. A template of the library is reused for new content without reading its reference again
 * (`rk plan <dir> --format <id>`), and a new video is matched against the library from the free reading
 * (`rk format match`), so that a remake can start from a format already made.
 *
 * The library is a directory of text files and the samples' videos (default ~/.rk/formats, RK_FORMATS or --lib):
 *   library.json              the samples, their signatures, and the names given to formats
 *   samples/<id>/template/    a copy of the saved template
 *   samples/<id>/reference.*  the reference video, when it was a file; remake.* the remake made from it; cover.jpg
 *   index.html                the library page (rk format list writes it)
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, relative, resolve } from 'node:path';
import { loadReading } from './analyze';
import { makeCard } from './card';
import { draftElements, needsFromDraft, overlayLines, type Reading } from './draft';
import type { Runner } from './popost';
import { parseTemplate } from './template';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObj) : []);
const readJson = (p: string): Json | undefined => {
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    return isObj(j) ? j : undefined;
  } catch {
    return undefined;
  }
};
const round = (x: number, d = 1): number => Math.round(x * 10 ** d) / 10 ** d;
const dec = (n: number): string => String(n).replace('.', ',');

export type FrameKind = 'toàn khung' | 'khung trong' | 'đồ hoạ';
export type Reveal = 'từng từ' | 'gõ chữ' | 'mờ dần' | 'trượt, bật' | 'hiện ngay' | 'hiệu ứng riêng';

/** The structure of a video as a format sees it: what stays when the content changes. */
export interface Signature {
  /** a saved template (all of it) or a reading of the frames (no layout of the frame, no way the text appears) */
  readonly from: 'template' | 'reading';
  readonly seconds: number;
  /** shots of at least MIN_SHOT seconds: a flash of a few frames is not a shot of the format */
  readonly shots: number;
  readonly secondsPerShot: number;
  /** where the pictures of those shots come from */
  readonly needs: { readonly clip: number; readonly capture: number; readonly scene: number };
  /** caption lines shown on the picture */
  readonly lines: number;
  readonly position?: string;
  readonly frame?: FrameKind;
  readonly reveal?: Reveal;
  /** popost's speech kinds */
  readonly speech: readonly string[];
}

export const MIN_SHOT = 0.3;
/** A picture layer covering at least this share of the frame fills it. */
const FULL = 0.85;
const PICTURE = new Set(['screen', 'footage', 'picture', 'person', 'product']);

/** Where most lines sit: the band of the frame their centres fall in (as rk card says it). */
export const band = (y: number): string => (y < 0.33 ? 'trên' : y > 0.66 ? 'dưới' : 'giữa');

/** The value with the most weight; the first seen on a tie. */
const dominant = <T>(pairs: readonly (readonly [T | undefined, number])[]): T | undefined => {
  const sums = new Map<T, number>();
  for (const [v, w] of pairs) if (v !== undefined) sums.set(v, (sums.get(v) ?? 0) + w);
  let best: T | undefined;
  let most = -1;
  for (const [v, w] of sums) if (w > most) [best, most] = [v, w];
  return best;
};

/** How a shot's text appears, from the reader's words (elements.json captions.reveal); undefined when carried over. */
export const revealOf = (text: unknown): Reveal | undefined => {
  const t = typeof text === 'string' ? text.toLowerCase().trim() : '';
  if (!t || /^(held|same as|kept|carried|none\b|no caption)/.test(t)) return undefined;
  if (/word|karaoke|từng từ/.test(t)) return 'từng từ';
  if (/typewriter|\btyp(ed|es|ing)\b|letter by letter|character by character|gõ/.test(t)) return 'gõ chữ';
  if (/burst|sparkle|explod|particle|glitch|flip|petal|shatter|custom/.test(t)) return 'hiệu ứng riêng';
  if (/fade|dissolve|blur/.test(t)) return 'mờ dần';
  if (/slide|pop|scale|bounce|zoom|rise|drop|wipe|grow/.test(t)) return 'trượt, bật';
  if (/at once|on the cut|instant|appears|static|hard cut|cut in/.test(t)) return 'hiện ngay';
  return 'hiệu ứng riêng';
};

const revealOfShot = (shot: Json): Reveal | undefined => {
  const el = isObj(shot.elements) ? shot.elements : {};
  return revealOf(isObj(el.captions) ? el.captions.reveal : undefined);
};

/** The layout of a shot's frame: one picture filling it, a picture in a frame or band, or drawn only. */
export const frameOf = (shot: Json, inset: boolean): FrameKind => {
  const el = isObj(shot.elements) ? shot.elements : undefined;
  if (el) {
    const pictures = list(el.content).filter((l) => PICTURE.has(String(l.kind)));
    if (!pictures.length) return 'đồ hoạ';
    if (inset) return 'khung trong';
    const area = Math.max(...pictures.map((l) => (Array.isArray(l.box) ? (Number(l.box[2]) || 0) * (Number(l.box[3]) || 0) : 1)));
    return el.frame === 'full' || area >= FULL ? 'toàn khung' : 'khung trong';
  }
  if (inset) return 'khung trong';
  return shot.source === 'colour' ? 'đồ hoạ' : 'toàn khung';
};

const countNeeds = (needs: readonly string[]) => ({
  clip: needs.filter((n) => n === 'clip').length,
  capture: needs.filter((n) => n === 'capture').length,
  scene: needs.filter((n) => n === 'scene').length,
});

/** The signature of a saved template (template.json). */
export const signatureFromTemplate = (raw: unknown): Signature => {
  const info = parseTemplate(raw);
  const t = raw as Json;
  const rawShots = list(t.shots);
  const long = info.shots.filter((s) => s.seconds >= MIN_SHOT);
  const shots = long.length ? long : info.shots;
  const seconds = info.frames / info.canvas.fps;
  const caps = isObj(t.captions) ? t.captions : undefined;
  const lines = caps ? list(caps.beats).filter((b) => b.shown !== false).length : 0;
  const centre = caps && isObj(caps.line) ? Number(caps.line.centre) : NaN;
  const inset = isObj(t.inset);
  const speech = isObj(t.speech) && Array.isArray(t.speech.kinds) ? t.speech.kinds.map(String) : [];
  return {
    from: 'template',
    seconds: round(seconds, 2),
    shots: shots.length,
    secondsPerShot: round(seconds / Math.max(1, shots.length)),
    needs: countNeeds(shots.map((s) => s.need)),
    lines,
    ...(lines && Number.isFinite(centre) ? { position: band(centre) } : {}),
    ...(shots.length ? { frame: dominant(shots.map((s) => [frameOf(rawShots[s.index] ?? {}, inset), s.frames] as const)) } : {}),
    ...(lines ? { reveal: dominant(shots.map((s) => [revealOfShot(rawShots[s.index] ?? {}), 1] as const)) } : {}),
    speech,
  };
};

/** The signature of a reading of the frames (rk analyze, rk card): no layout of the frame, no way the text appears. */
export const signatureFromReading = (reading: Reading, draft: Json): Signature => {
  const fps = reading.fps || 30;
  const seconds = reading.frames / fps;
  const all = needsFromDraft(reading, draft).shots;
  const long = all.filter((s) => s.seconds >= MIN_SHOT);
  const shots = long.length ? long : all;
  const lines = overlayLines(reading);
  const position = dominant(lines.map((l) => [band((l.box[1] ?? 0) + (l.box[3] ?? 0) / 2), 1] as const));
  return {
    from: 'reading',
    seconds: round(seconds, 2),
    shots: shots.length,
    secondsPerShot: round(seconds / Math.max(1, shots.length)),
    needs: countNeeds(shots.map((s) => s.need)),
    lines: lines.length,
    ...(position ? { position } : {}),
    speech: reading.speechKinds,
  };
};

const shotBucket = (n: number): string => (n <= 1 ? '1 cảnh' : n <= 3 ? '2–3 cảnh' : n <= 6 ? '4–6 cảnh' : n <= 10 ? '7–10 cảnh' : '11+ cảnh');
const lineBucket = (n: number): string => (n === 0 ? 'không chữ' : n <= 2 ? '1–2 dòng' : n <= 5 ? '3–5 dòng' : n <= 9 ? '6–9 dòng' : '10+ dòng');

/** The four things a format is grouped by: shots, caption lines, the layout of the frame, how the text appears. */
export const formatKey = (s: Signature): string =>
  [shotBucket(s.shots), lineBucket(s.lines), s.frame ?? 'khung chưa rõ', s.lines ? (s.reveal ?? 'hiện chữ chưa rõ') : 'không hiện chữ'].join(' · ');
export const formatId = (key: string): string => `f-${createHash('sha1').update(key).digest('hex').slice(0, 6)}`;

export const needsText = (n: Signature['needs']): string =>
  [n.clip ? `${n.clip} clip` : '', n.capture ? `${n.capture} quay màn hình` : '', n.scene ? `${n.scene} đồ hoạ` : ''].filter(Boolean).join(', ') || 'không có cảnh';

const SPEECH: Record<string, string> = { narration: 'lời dẫn', 'on-camera': 'người nói trước ống kính', exhibit: 'âm thanh gốc', fragments: 'vài mảnh lời', none: 'không lời' };
const speechWords = (k: readonly string[]): string => k.map((x) => SPEECH[x] ?? x).join(', ') || 'chưa rõ';

const ratio = (x: number, y: number): number => (x === y ? 1 : Math.max(x, y) <= 0 ? 1 : Math.min(x, y) / Math.max(x, y));

export interface Likeness {
  /** 0..1 */
  readonly score: number;
  /** how the new video (a) differs from the format (b), the largest first */
  readonly differences: readonly string[];
}

/** How alike two structures are: the weighted share of what they have in common. */
export const likeness = (a: Signature, b: Signature): Likeness => {
  const parts: { w: number; s: number; diff?: string }[] = [];
  const add = (w: number, s: number, diff: string) => parts.push({ w, s, ...(s < 0.999 ? { diff } : {}) });
  add(2, ratio(a.shots, b.shots), `${a.shots} cảnh so với ${b.shots}`);
  const ta = a.needs.clip + a.needs.capture + a.needs.scene || 1;
  const tb = b.needs.clip + b.needs.capture + b.needs.scene || 1;
  const l1 = Math.abs(a.needs.clip / ta - b.needs.clip / tb) + Math.abs(a.needs.capture / ta - b.needs.capture / tb) + Math.abs(a.needs.scene / ta - b.needs.scene / tb);
  add(2, 1 - l1 / 2, `nguồn hình: ${needsText(a.needs)} so với ${needsText(b.needs)}`);
  add(1.5, ratio(a.secondsPerShot, b.secondsPerShot), `${dec(a.secondsPerShot)} s/cảnh so với ${dec(b.secondsPerShot)}`);
  add(1.5, ratio(a.lines, b.lines), `${a.lines} dòng chữ so với ${b.lines}`);
  add(1, ratio(a.seconds, b.seconds), `${dec(a.seconds)} s so với ${dec(b.seconds)}`);
  // no kinds: the speech was not read (a template saved before the kinds existed), so it is not compared
  if (a.speech.length && b.speech.length) {
    const sa = new Set(a.speech.filter((k) => k !== 'none'));
    const sb = new Set(b.speech.filter((k) => k !== 'none'));
    const union = new Set([...sa, ...sb]);
    add(1, union.size ? [...sa].filter((k) => sb.has(k)).length / union.size : 1, `lời nói: ${speechWords(a.speech)} so với ${speechWords(b.speech)}`);
  }
  if (a.position && b.position) add(1, a.position === b.position ? 1 : 0, `chữ ở ${a.position} so với ${b.position}`);
  if (a.frame && b.frame) add(1, a.frame === b.frame ? 1 : 0, `khung: ${a.frame} so với ${b.frame}`);
  if (a.reveal && b.reveal && a.lines && b.lines) add(1, a.reveal === b.reveal ? 1 : 0, `chữ hiện: ${a.reveal} so với ${b.reveal}`);
  const score = parts.reduce((n, p) => n + p.w * p.s, 0) / parts.reduce((n, p) => n + p.w, 0);
  const differences = parts.filter((p) => p.diff).sort((x, y) => y.w * (1 - y.s) - x.w * (1 - x.s)).map((p) => p.diff as string);
  return { score: Math.round(score * 1000) / 1000, differences };
};

/** At least this alike: the format fits, plan from it. */
export const FITS = 0.85;
/** At least this alike: close, plan from it and change what differs. */
export const CLOSE = 0.7;
export const verdictOf = (score: number): 'khớp' | 'gần giống' | 'khác' => (score >= FITS ? 'khớp' : score >= CLOSE ? 'gần giống' : 'khác');

// ---------------------------------------------------------------------------------------------------------------- library

export interface Sample {
  readonly id: string;
  readonly name: string;
  /** the format: formatId(key) */
  readonly format: string;
  readonly key: string;
  readonly signature: Signature;
  /** what makes two adds the same template: its measurement hash, or the folder it came from */
  readonly identity: string;
  /** relative to the library */
  readonly template: string;
  readonly reference?: { readonly video?: string; readonly url?: string; readonly title?: string };
  readonly remake?: string;
  readonly cover?: string;
  /** the kind of opening line (rk card) */
  readonly hook?: string;
  readonly from: string;
  readonly addedAt: string;
}

export interface Library {
  readonly version: 1;
  readonly samples: Readonly<Record<string, Sample>>;
  /** names people gave formats, by format id */
  readonly names: Readonly<Record<string, string>>;
}

export const libraryDir = (env: NodeJS.ProcessEnv, flag?: string): string => resolve(flag ?? env.RK_FORMATS ?? join(homedir(), '.rk', 'formats'));

export const readLibrary = (dir: string): Library => {
  const j = readJson(join(dir, 'library.json'));
  return { version: 1, samples: isObj(j?.samples) ? (j.samples as Record<string, Sample>) : {}, names: isObj(j?.names) ? (j.names as Record<string, string>) : {} };
};

export const writeLibrary = (dir: string, lib: Library): void => {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `library.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(lib, null, 2));
  renameSync(tmp, join(dir, 'library.json'));
};

const slug = (s: string): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'mau';

const isUrl = (s: string): boolean => /^https?:\/\//i.test(s);

export interface FormatGroup {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly samples: readonly Sample[];
  /** a sample with both its reference video and a remake made from it */
  readonly complete: boolean;
}

/** The formats of the library: its samples grouped by their key, the largest group first. */
export const formatsOf = (lib: Library): FormatGroup[] => {
  const groups = new Map<string, Sample[]>();
  for (const s of Object.values(lib.samples)) groups.set(s.format, [...(groups.get(s.format) ?? []), s]);
  return [...groups.entries()]
    .map(([id, samples]) => {
      const sorted = [...samples].sort((a, b) => a.addedAt.localeCompare(b.addedAt));
      const key = sorted[0]?.key ?? '';
      return { id, key, name: lib.names[id] ?? key, samples: sorted, complete: sorted.some((s) => (s.reference?.video || s.reference?.url) && s.remake) };
    })
    .sort((a, b) => Number(b.complete) - Number(a.complete) || b.samples.length - a.samples.length || a.name.localeCompare(b.name));
};

/** The sample a plan starts from: one with a remake made from it, the newest; the newest otherwise. */
export const bestSample = (g: FormatGroup): Sample | undefined => [...g.samples].reverse().find((s) => s.remake) ?? g.samples[g.samples.length - 1];

/** A sample by its id, a format by its id or its name. */
export const findFormat = (lib: Library, ref: string): { group?: FormatGroup; sample?: Sample } => {
  const groups = formatsOf(lib);
  const s = lib.samples[ref];
  if (s) return { group: groups.find((g) => g.id === s.format), sample: s };
  const g = groups.find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
  return g ? { group: g, sample: bestSample(g) } : {};
};

export interface AddOptions {
  readonly name?: string;
  /** a video file or the link of the post */
  readonly reference?: string;
  readonly remake?: string;
  readonly now?: Date;
}

export interface AddResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly sample?: Sample;
  readonly group?: FormatGroup;
  /** the same template was in the library: its entry was brought up to date */
  readonly replaced?: boolean;
  readonly notes: readonly string[];
}

/** Adds a saved template (its folder, or a work folder with template/) to the library, with its videos. */
export const addFormat = async (run: Runner | undefined, env: NodeJS.ProcessEnv, dir: string, input: string, o: AddOptions = {}): Promise<AddResult> => {
  const src = resolve(input);
  if (!existsSync(src) || !statSync(src).isDirectory()) return { ok: false, code: 2, error: `không có thư mục ${src}`, notes: [] };
  const work = existsSync(join(src, 'template', 'template.json')) ? src : undefined;
  const templateDir = work ? join(src, 'template') : src;
  const raw = readJson(join(templateDir, 'template.json'));
  if (!raw) return { ok: false, code: 1, error: `${src} không có template.json (popost video template save) hay template/template.json (rk plan)`, notes: [] };
  let signature: Signature;
  try {
    signature = signatureFromTemplate(raw);
  } catch (e) {
    return { ok: false, code: 1, error: `${join(templateDir, 'template.json')}: ${(e as Error).message}`, notes: [] };
  }
  // check the videos before anything is copied
  if (o.reference && !isUrl(o.reference) && !existsSync(o.reference)) return { ok: false, code: 2, error: `không có video mẫu ${o.reference}`, notes: [] };
  if (o.remake && !existsSync(o.remake)) return { ok: false, code: 2, error: `không có video remake ${o.remake}`, notes: [] };
  const lib = readLibrary(dir);
  const measure = isObj(raw.source) && typeof raw.source.measure === 'string' ? raw.source.measure : '';
  const identity = measure || templateDir;
  const old = Object.values(lib.samples).find((s) => s.identity === identity);
  const name = o.name ?? old?.name ?? (typeof raw.name === 'string' && raw.name ? raw.name : basename(work ?? templateDir));
  const id = old?.id ?? `${slug(name)}-${createHash('sha1').update(identity).digest('hex').slice(0, 4)}`;
  const home = join(dir, 'samples', id);
  const notes: string[] = [];

  if (resolve(templateDir) !== join(home, 'template')) {
    rmSync(join(home, 'template'), { recursive: true, force: true });
    mkdirSync(home, { recursive: true });
    cpSync(templateDir, join(home, 'template'), { recursive: true });
  }

  const copy = (file: string, as: string): string => {
    const to = join(home, `${as}${extname(file).toLowerCase() || '.mp4'}`);
    if (resolve(file) !== to) cpSync(file, to);
    return relative(dir, to);
  };
  const card = work ? readJson(join(work, 'card.json')) : undefined;
  const cardSource = isObj(card?.source) ? card.source : {};
  let reference: Sample['reference'] = old?.reference;
  const refFile = o.reference && !isUrl(o.reference) ? o.reference : work && existsSync(join(work, 'reference.mp4')) ? join(work, 'reference.mp4') : undefined;
  if (o.reference && isUrl(o.reference)) reference = { ...reference, url: o.reference };
  if (refFile) reference = { ...reference, video: copy(refFile, 'reference') };
  if (typeof cardSource.url === 'string' && !reference?.url) reference = { ...reference, url: cardSource.url };
  if (typeof cardSource.title === 'string' && !reference?.title) reference = { ...reference, title: cardSource.title };

  let remake = old?.remake;
  if (o.remake) remake = copy(o.remake, 'remake');
  else if (work && existsSync(join(work, 'remake.mp4'))) remake = copy(join(work, 'remake.mp4'), 'remake');

  let cover = old?.cover;
  const cardCover = work ? join(work, 'card-look', 'at-01.jpg') : '';
  if (cardCover && existsSync(cardCover)) cover = copy(cardCover, 'cover');
  else if (!cover && run && reference?.video) {
    const at = isObj(card?.hook) && typeof card.hook.at === 'number' ? Math.max(0.1, card.hook.at) : 0.5;
    // a cover is a convenience: without popost (or a frame it can read) the sample has none
    const look = await run(['video', 'look', join(dir, reference.video), '--at', String(at), '--out', join(home, 'look')], { env, timeoutMs: 120_000 }).catch(() => undefined);
    if (look?.code === 0 && existsSync(join(home, 'look', 'at-01.jpg'))) cover = relative(dir, join(home, 'look', 'at-01.jpg'));
  }

  const key = formatKey(signature);
  const sample: Sample = {
    id,
    name,
    format: formatId(key),
    key,
    signature,
    identity,
    template: relative(dir, join(home, 'template')),
    ...(reference && Object.keys(reference).length ? { reference } : {}),
    ...(remake ? { remake } : {}),
    ...(cover ? { cover } : {}),
    ...(isObj(card?.hook) && typeof card.hook.kind === 'string' ? { hook: card.hook.kind } : old?.hook ? { hook: old.hook } : {}),
    from: work ?? templateDir,
    addedAt: old?.addedAt ?? (o.now ?? new Date()).toISOString(),
  };
  const next: Library = { ...lib, samples: { ...lib.samples, [id]: sample } };
  writeLibrary(dir, next);
  writeFileSync(join(dir, 'index.html'), libraryHtml(next));
  if (!sample.reference) notes.push(`chưa có video mẫu: rk format add ${src} --reference <file hoặc link>`);
  if (!sample.remake) notes.push(`chưa có remake mẫu: rk format add ${src} --remake <file.mp4> (rk make ghi remake.mp4)`);
  if (signature.lines && !signature.reveal) notes.push('template không có bản đọc khung hình (elements.json): chưa biết chữ hiện ra thế nào');
  return { ok: true, code: 0, sample, group: formatsOf(next).find((g) => g.id === sample.format), ...(old ? { replaced: true } : {}), notes };
};

export const removeSample = (dir: string, id: string): boolean => {
  const lib = readLibrary(dir);
  if (!lib.samples[id]) return false;
  const { [id]: _gone, ...samples } = lib.samples;
  rmSync(join(dir, 'samples', id), { recursive: true, force: true });
  const next = { ...lib, samples };
  writeLibrary(dir, next);
  writeFileSync(join(dir, 'index.html'), libraryHtml(next));
  return true;
};

export const nameFormat = (dir: string, ref: string, name: string): FormatGroup | undefined => {
  const lib = readLibrary(dir);
  const { group } = findFormat(lib, ref);
  if (!group) return undefined;
  const next = { ...lib, names: { ...lib.names, [group.id]: name } };
  writeLibrary(dir, next);
  writeFileSync(join(dir, 'index.html'), libraryHtml(next));
  return formatsOf(next).find((g) => g.id === group.id);
};

export interface Match {
  readonly group: FormatGroup;
  readonly sample: Sample;
  readonly score: number;
  readonly verdict: 'khớp' | 'gần giống' | 'khác';
  readonly differences: readonly string[];
}

/** The formats closest to a signature, each by its closest sample. */
export const matchFormats = (lib: Library, sig: Signature, limit = 3): Match[] =>
  formatsOf(lib)
    .map((group) => {
      const best = group.samples.map((sample) => ({ sample, ...likeness(sig, sample.signature) })).sort((a, b) => b.score - a.score)[0];
      return best ? { group, sample: best.sample, score: best.score, verdict: verdictOf(best.score), differences: best.differences } : undefined;
    })
    .filter((m): m is Match => !!m)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit));

/** The goal of P3-3: this many formats, each with a reference video and a remake made from it. */
export const GOAL = 20;

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const safeUrl = (u: string | undefined): string | undefined => (u && isUrl(u) ? u : undefined);
/** a path of the library as a link of its page */
const href = (p: string): string => p.split('/').map(encodeURIComponent).join('/');

export const libraryHtml = (lib: Library): string => {
  const groups = formatsOf(lib);
  const done = groups.filter((g) => g.complete).length;
  const sections = groups.map((g) => {
    const s0 = g.samples[0]?.signature;
    const named = g.name !== g.key;
    const chips = s0
      ? [...(named ? g.key.split(' · ') : []), `${dec(s0.secondsPerShot)} s/cảnh`, s0.position ? `chữ ở ${s0.position}` : '', s0.speech.length ? speechWords(s0.speech) : ''].filter(Boolean)
      : [];
    const samples = g.samples.map((s) => {
      const url = safeUrl(s.reference?.url);
      const media = (label: string, p?: string, poster?: string) => (p ? `<figure><video src="${esc(href(p))}${poster ? '' : '#t=0.5'}" controls preload="metadata" playsinline${poster ? ` poster="${esc(href(poster))}"` : ''}></video><figcaption>${label}</figcaption></figure>` : `<figure class="missing"><div>chưa có</div><figcaption>${label}</figcaption></figure>`);
      return `<article class="sample">
<div class="media">${media('Video mẫu', s.reference?.video, s.cover)}${media('Remake mẫu', s.remake)}</div>
<h3>${esc(s.name)} <span class="sub">${esc(s.id)}</span></h3>
<p class="sub">${esc([`${s.signature.shots} cảnh`, `${dec(s.signature.seconds)} s`, needsText(s.signature.needs), `${s.signature.lines} dòng chữ`, s.hook ? `mở đầu: ${s.hook}` : ''].filter(Boolean).join(' · '))}${url ? ` · <a href="${esc(url)}">link gốc</a>` : ''}</p>
<p class="cmd"><code>rk plan &lt;thư mục mới&gt; --format ${esc(s.id)}</code></p>
</article>`;
    }).join('\n');
    return `<section class="format">
<h2>${esc(g.name)}</h2>
<p class="sub meta">${esc(g.id)} · ${g.samples.length} mẫu${g.complete ? '' : ' · chưa đủ video mẫu và remake mẫu'}</p>
<p class="chips">${chips.map((c) => `<span>${esc(c)}</span>`).join('')}</p>
<div class="samples">${samples}</div>
</section>`;
  }).join('\n');
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Thư viện định dạng</title>
<style>
:root{--page:#f9f9f9;--surface:#fff;--ink:#191919;--ink-2:#666;--line:#e7e7e7;--border:rgba(11,11,11,.1);--chip:#f0f0f0;--link:#257de0;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink-2:#9c9c9c;--line:#303030;--border:rgba(255,255,255,.1);--chip:#262626;--link:#338ced;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px 40px}h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:0 0 2px}h3{font-size:15px;margin:10px 0 2px}h2,h3{overflow-wrap:anywhere}
.sub{color:var(--ink-2);font-weight:400}a{color:var(--link)}
.format{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px;margin-top:20px}
.meta{margin:0 0 8px;font-size:13px}.chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 6px}.chips span{background:var(--chip);border-radius:999px;padding:2px 10px;font-size:13px}
.samples{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}
.sample{border-top:1px solid var(--line);padding-top:12px}.media{display:flex;gap:8px}
figure{margin:0;flex:1;min-width:0}video,figure.missing div{width:100%;aspect-ratio:9/16;border-radius:8px;background:#000;display:block;object-fit:contain}
figure.missing div{display:flex;align-items:center;justify-content:center;background:var(--chip);color:var(--ink-2);font-size:13px}
figcaption{font-size:12px;color:var(--ink-2);margin-top:2px}.cmd{margin:4px 0 0;font-size:13px;overflow-wrap:anywhere}code{font-size:12px}
footer{color:var(--ink-2);font-size:13px;margin-top:24px}
</style></head><body><main>
<h1>Thư viện định dạng</h1>
<p class="sub">${groups.length} định dạng, ${Object.keys(lib.samples).length} mẫu · ${done}/${GOAL} định dạng có đủ video mẫu và remake mẫu</p>
${sections || '<p>Chưa có định dạng nào: <code>rk format add &lt;thư mục remake&gt;</code>.</p>'}
<footer>Một định dạng gom các template có cùng số cảnh, số dòng chữ, bố cục khung và kiểu hiện chữ. Remake từ một định dạng không cần đọc lại video mẫu: <code>rk plan &lt;thư mục&gt; --format &lt;id&gt;</code>. Video mới: <code>rk format match &lt;video&gt;</code>.</footer>
</main></body></html>
`;
};

export const writeLibraryPage = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  const page = join(dir, 'index.html');
  writeFileSync(page, libraryHtml(readLibrary(dir)));
  return page;
};

/** Copies a format's template into a work folder for rk plan; refuses to replace a template already there. */
export const templateForPlan = (libDir: string, ref: string, work: string): { ok: true; sample: Sample; group: FormatGroup } | { ok: false; error: string } => {
  const lib = readLibrary(libDir);
  const { group, sample } = findFormat(lib, ref);
  if (!group || !sample) return { ok: false, error: `không có định dạng hay mẫu '${ref}' trong ${libDir} (rk format list)` };
  const src = join(libDir, sample.template);
  if (!existsSync(join(src, 'template.json'))) return { ok: false, error: `mẫu ${sample.id} thiếu template.json (${src})` };
  const dst = join(work, 'template');
  if (existsSync(dst)) return { ok: false, error: `${dst} đã có: dùng một thư mục mới cho remake từ định dạng` };
  mkdirSync(work, { recursive: true });
  cpSync(src, dst, { recursive: true });
  return { ok: true, sample, group };
};

export interface InputSignature {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly signature?: Signature;
  /** the work folder the reading is in, when the input was read (a video or a PostBundle) */
  readonly dir?: string;
}

/**
 * The signature of what rk format match is given: a saved template (all of it), a work folder with a template or a
 * reading, or a video or PostBundle, read for free on this machine as rk card reads it.
 */
export const signatureOfInput = async (run: Runner, env: NodeJS.ProcessEnv, input: string, o: { dir?: string } = {}): Promise<InputSignature> => {
  const src = resolve(input);
  if (!existsSync(src)) return { ok: false, code: 2, error: `không có ${src}` };
  const isDir = statSync(src).isDirectory();
  const tplFile = !isDir && basename(src) === 'template.json' ? src : isDir && existsSync(join(src, 'template.json')) ? join(src, 'template.json') : isDir && existsSync(join(src, 'template', 'template.json')) ? join(src, 'template', 'template.json') : undefined;
  if (tplFile) {
    try {
      return { ok: true, code: 0, signature: signatureFromTemplate(readJson(tplFile)) };
    } catch (e) {
      return { ok: false, code: 1, error: `${tplFile}: ${(e as Error).message}` };
    }
  }
  let dir = isDir && existsSync(join(src, 'ref', 'measure.json')) ? src : undefined;
  if (!dir) {
    const card = await makeCard(run, env, { input: src, dir: o.dir });
    if (!card.ok || !card.dir) return { ok: false, code: card.code || 1, error: card.error };
    dir = card.dir;
  }
  const ref = join(dir, 'ref');
  const reading = loadReading(ref);
  const draft = readJson(join(ref, 'elements.json')) ?? readJson(join(ref, 'elements.draft.json')) ?? draftElements(reading);
  return { ok: true, code: 0, signature: signatureFromReading(reading, draft), dir };
};
