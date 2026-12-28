/**
 * `rk export <video> [--platform tiktok|reels|shorts|all]` (P1-7 and P1-8): checks a finished video against each
 * platform and writes a folder ready to post: the video, a cover, the captions as .srt, post.md (title, caption and
 * hashtags to write, and a checklist) and checks.json.
 *
 * The checks: length against the platform's limits, the 9:16 frame and its resolution, text the platform's interface
 * would cover (the rendered frames are read with the text reader and every line outside the safe area is named), and
 * rights: the reference's own music, words of the reference still on screen, generated clips that need the platform's
 * AI-generated label.
 *
 * Safe areas and limits come from third-party guides (2026) and the platforms change their interfaces: they are
 * estimates to preview against, overridable with --safe. Platforms publish official safe zones mainly for ads.
 */
import { execFile } from 'node:child_process';
import { C2PA_FIX, detectC2pa, signVideo, type Credentials, type Exec } from './c2pa';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { ocrAdapter } from './adapters';
import type { Runner } from './popost';

export interface Preset {
  readonly id: 'tiktok' | 'reels' | 'shorts';
  readonly label: string;
  /** margins the interface covers, in pixels of a 1080x1920 frame: top, right, bottom, left */
  readonly safe: readonly [number, number, number, number];
  /** above it the platform refuses or stops treating the video as a short */
  readonly maxSeconds: number;
  /** above it the platform still takes it but recommends it less (when known) */
  readonly recommendSeconds?: number;
  readonly note: string;
}

export const PRESETS: readonly Preset[] = [
  { id: 'tiktok', label: 'TikTok', safe: [108, 120, 320, 60], maxSeconds: 3600, recommendSeconds: 600, note: 'tải lên tối đa 60 phút, quay trong app tối đa 10 phút; trên 3 phút chỉ một số tài khoản' },
  { id: 'reels', label: 'Instagram Reels', safe: [210, 84, 310, 0], maxSeconds: 1200, recommendSeconds: 180, note: 'tối đa 20 phút; trên 3 phút không còn được đề xuất cho người chưa theo dõi' },
  { id: 'shorts', label: 'YouTube Shorts', safe: [120, 96, 300, 0], maxSeconds: 180, note: 'tối đa 3 phút; dài hơn không còn là Short' },
];

export type Level = 'error' | 'warning' | 'note';
export interface Check {
  readonly level: Level;
  readonly id: string;
  readonly message: string;
}

/** The safe area as fractions of the frame [x, y, w, h], from margins given for 1080x1920. */
export const safeArea = (margins: readonly number[]): [number, number, number, number] => {
  const [t = 0, r = 0, b = 0, l = 0] = margins;
  return [l / 1080, t / 1920, 1 - (l + r) / 1080, 1 - (t + b) / 1920];
};

export interface TextCue {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly box: readonly number[];
  readonly samples: number;
  readonly role?: string;
}

/** The lines read on the frames that reach outside the safe area (by more than 0.5% of the frame), with where. */
export const unsafeLines = (cues: readonly TextCue[], area: readonly number[], fps: number): Check[] => {
  const [sx = 0, sy = 0, sw = 1, sh = 1] = area;
  const eps = 0.005;
  const hits: Check[] = [];
  for (const c of cues.filter((x) => x.samples >= 2 && /\p{L}/u.test(x.text))) {
    const [x = 0, y = 0, w = 0, h = 0] = c.box;
    const sides = [
      y < sy - eps ? 'trên' : '',
      y + h > sy + sh + eps ? 'dưới' : '',
      x < sx - eps ? 'trái' : '',
      x + w > sx + sw + eps ? 'phải' : '',
    ].filter(Boolean);
    if (sides.length) hits.push({ level: 'warning', id: 'safe-area', message: `"${c.text}" (${(c.start / fps).toFixed(1)}–${(c.end / fps).toFixed(1)} s) lấn vùng giao diện phía ${sides.join(', ')}` });
  }
  return hits;
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8')) as unknown;

const stamp = (seconds: number): string => {
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, k = 2) => String(n).padStart(k, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
};

/** The caption cues of a popost project (video.json) as SubRip text. Cue frames count from their named segment. */
export const srtFromProject = (video: unknown): string => {
  const v = isObj(video) ? video : {};
  const fps = isObj(v.canvas) ? Number(v.canvas.fps) || 30 : 30;
  const starts = new Map<string, number>();
  let at = 0;
  for (const s of (Array.isArray(v.segments) ? v.segments : []).filter(isObj)) {
    starts.set(String(s.id), at);
    at += Number(s.frames) || 0;
  }
  const cues = (Array.isArray(v.tracks) ? v.tracks : []).filter(isObj).filter((t) => t.type === 'caption')
    .flatMap((t) => (Array.isArray(t.cues) ? t.cues.filter(isObj) : []))
    .map((c) => {
      const d = isObj(c.during) ? c.during : {};
      const base = starts.get(String(d.segment)) ?? 0;
      return { text: String(c.text ?? ''), from: base + Number(d.from ?? 0), to: base + Number(d.to ?? 0) };
    })
    .filter((c) => c.text.trim() && c.to > c.from)
    .sort((a, b) => a.from - b.from);
  return cues.map((c, i) => `${i + 1}\n${stamp(c.from / fps)} --> ${stamp(c.to / fps)}\n${c.text}\n`).join('\n');
};

const STOP = new Set(['with', 'from', 'your', 'this', 'that', 'what', 'have', 'more', 'just', 'like', 'when', 'will', 'the', 'and', 'for', 'one', 'view', 'month', 'starts']);

/** Distinctive words of the reference's own text (its watermark and brand marks, and its caption lines). */
export const referenceWords = (refText: unknown, elements: unknown): Set<string> => {
  const words = new Set<string>();
  const add = (s: string) => {
    for (const w of s.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 4 && !STOP.has(w) && /\p{L}/u.test(w)) words.add(w);
  };
  const t = isObj(refText) ? refText : {};
  for (const c of (Array.isArray(t.cues) ? t.cues : []).filter(isObj)) if (c.role === 'watermark') add(String(c.text ?? ''));
  const e = isObj(elements) ? elements : {};
  for (const s of (Array.isArray(e.shots) ? e.shots : []).filter(isObj)) {
    const caps = isObj(s.captions) && Array.isArray(s.captions.lines) ? s.captions.lines : [];
    for (const l of caps) add(String(l));
    for (const l of (Array.isArray(s.layers) ? s.layers : []).filter(isObj)) if (l.kind === 'title' && typeof l.content === 'string') add(l.content);
  }
  return words;
};

/** Words of the reference still read on the remake's frames. */
export const leftoverWords = (cues: readonly TextCue[], words: ReadonlySet<string>): string[] => {
  const found = new Set<string>();
  for (const c of cues.filter((x) => x.samples >= 2)) for (const w of c.text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (words.has(w)) found.add(w);
  return [...found].sort();
};

const exec = (cmd: string, args: string[]): Promise<{ code: number; stderr: string }> =>
  new Promise((res) => execFile(cmd, args, (err, _out, stderr) => res({ code: err ? 1 : 0, stderr: String(stderr) })));

export interface ExportOptions {
  readonly video: string;
  readonly dir?: string;
  readonly platforms?: readonly Preset['id'][];
  readonly out?: string;
  readonly cover?: number;
  readonly safe?: readonly number[];
  /** false: no Content Credentials (rk export --no-c2pa) */
  readonly c2pa?: boolean;
  /** runs c2patool (tests pass a stand-in) */
  readonly exec?: Exec;
  /** the project the video was rendered from (default: <dir>/project; rk localize: the language's own) */
  readonly project?: string;
  /** the post's own words (default: <dir>/post.json when there is one): title, description, hashtags */
  readonly post?: Post;
  /** words of the original language that must not be on screen any more (rk localize) */
  readonly sourceWords?: { readonly lang: string; readonly words: readonly string[] };
}

export interface Post {
  readonly title?: string;
  readonly description?: string;
  readonly hashtags?: string;
}

export interface PlatformResult {
  readonly platform: Preset['id'];
  readonly folder: string;
  readonly checks: readonly Check[];
  readonly files: readonly string[];
}

export interface ExportResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly video?: { readonly width: number; readonly height: number; readonly fps: number; readonly seconds: number };
  readonly platforms?: readonly PlatformResult[];
  readonly shared?: readonly Check[];
  readonly c2pa?: { readonly signed: boolean; readonly credentials?: Credentials };
}

export const exportVideo = async (run: Runner, env: NodeJS.ProcessEnv, o: ExportOptions): Promise<ExportResult> => {
  const video = resolve(o.video);
  if (!existsSync(video)) return { ok: false, code: 2, error: `không có file ${video}` };
  const dir = resolve(o.dir ?? resolve(video, '..'));
  const project = resolve(o.project ?? join(dir, 'project'));
  const postFile = join(dir, 'post.json');
  const post: Post | undefined = o.post ?? (existsSync(postFile) ? (readJson(postFile) as Post) : undefined);
  const probe = await run(['video', 'probe', video], { env });
  const p = isObj(probe.json) ? probe.json : {};
  if (probe.code !== 0 || p.ok !== true) return { ok: false, code: 1, error: `popost video probe: ${probe.stdout.trim() || probe.stderr.trim()}` };
  const width = Number(p.width);
  const height = Number(p.height);
  const fps = Number(p.fps) || 30;
  const seconds = Number(p.duration) || 0;

  // shared checks: frame, rights
  const shared: Check[] = [];
  if (Math.abs(width / height - 9 / 16) > 0.01) shared.push({ level: 'error', id: 'aspect', message: `khung ${width}×${height} không phải 9:16` });
  else if (height < 1920) shared.push({ level: 'warning', id: 'resolution', message: `${width}×${height}: dưới 1080×1920, ảnh sẽ bị phóng to` });
  if (p.hasAudio !== true) shared.push({ level: 'warning', id: 'audio', message: 'video không có âm thanh' });
  const musicPlan = join(project, 'music-plan.json');
  if (existsSync(musicPlan) && isObj(readJson(musicPlan)) && (readJson(musicPlan) as Json).music === 'reference') {
    shared.push({ level: 'warning', id: 'music', message: 'nhạc là nhạc gốc của video mẫu: khi đăng, chọn bài đó trong thư viện nhạc của nền tảng, hoặc thay bằng file nhạc của bạn (popost video music own)' });
  }
  const assets = join(project, 'assets');
  const generated = existsSync(assets) ? readdirSync(assets).filter((f) => f.endsWith('.material.json')).length : 0;
  if (generated) shared.push({ level: 'warning', id: 'ai-label', message: `${generated} clip sinh bằng AI: bật nhãn nội dung AI khi đăng (TikTok "AI-generated", YouTube "altered or synthetic content", Meta "AI info")` });

  // Content Credentials: the copies every platform gets carry a C2PA manifest declaring the generative AI in them
  let source = video;
  let c2pa: ExportResult['c2pa'];
  if (generated && o.c2pa !== false) {
    const tool = await detectC2pa(env, o.exec);
    if (!tool.tool) {
      shared.push({ level: 'warning', id: 'c2pa', message: `chưa gắn Content Credentials (C2PA) cho video có clip AI: ${C2PA_FIX}. TikTok và Meta đọc C2PA để tự gắn nhãn AI` });
      c2pa = { signed: false };
    } else {
      const signedPath = join(mkdtempSync(join(tmpdir(), 'rk-c2pa-out-')), basename(video));
      const s = await signVideo(env, video, signedPath, o.exec);
      if (s.ok) {
        source = signedPath;
        shared.push({ level: 'note', id: 'c2pa', message: `đã gắn Content Credentials (C2PA): tổ hợp có thành phần AI tạo sinh (IPTC compositeSynthetic)${s.credentials?.trusted ? '' : '; ký bằng chứng chỉ thử của c2patool nên trình kiểm báo người ký chưa được tin cậy (khoá riêng: cấu hình của c2patool)'}` });
      } else shared.push({ level: 'warning', id: 'c2pa', message: `không gắn được C2PA: ${s.error}` });
      c2pa = { signed: s.ok, ...(s.credentials ? { credentials: s.credentials } : {}) };
    }
  }

  // the text on the rendered frames, read once for every platform
  let cues: TextCue[] = [];
  const childEnv: NodeJS.ProcessEnv = { ...env };
  const ocr = ocrAdapter();
  if (!childEnv.POPOST_OCR_CMD && ocr.built && ocr.path) childEnv.POPOST_OCR_CMD = ocr.path;
  if (childEnv.POPOST_OCR_CMD) {
    childEnv.POPOST_OCR_JOBS ??= '4';
    const textOut = join(mkdtempSync(join(tmpdir(), 'rk-export-')), 'text.json');
    const read = await run(['video', 'text', video, '--out', textOut], { env: childEnv, timeoutMs: 900_000 });
    if (read.code === 0 && existsSync(textOut)) {
      const t = readJson(textOut);
      cues = (isObj(t) && Array.isArray(t.cues) ? t.cues.filter(isObj) : []).map((c) => ({
        text: String(c.text ?? ''), start: Number(c.start) || 0, end: Number(c.end) || 0, box: Array.isArray(c.box) ? c.box.map(Number) : [], samples: Number(c.samples) || 0, role: String(c.role ?? ''),
      }));
    } else shared.push({ level: 'note', id: 'ocr', message: `không đọc được chữ trên khung hình: ${read.stderr.trim().split('\n').pop() ?? ''}` });
  } else {
    shared.push({ level: 'note', id: 'ocr', message: 'không có trình đọc chữ (POPOST_OCR_CMD): bỏ qua kiểm vùng an toàn và chữ còn sót; macOS: rk setup --yes' });
  }
  const refText = join(dir, 'ref', 'text.json');
  const elements = join(dir, 'ref', 'elements.json');
  if (cues.length && (existsSync(refText) || existsSync(elements))) {
    const left = leftoverWords(cues, referenceWords(existsSync(refText) ? readJson(refText) : undefined, existsSync(elements) ? readJson(elements) : undefined));
    if (left.length) shared.push({ level: 'warning', id: 'leftover-text', message: `chữ của video mẫu còn trên màn hình: ${left.join(', ')} (thương hiệu hoặc câu cũ)` });
  }
  if (cues.length && o.sourceWords?.words.length) {
    const left = leftoverWords(cues, new Set(o.sourceWords.words.map((w) => w.toLowerCase())));
    if (left.length) shared.push({ level: 'warning', id: 'untranslated', message: `chữ của bản gốc (${o.sourceWords.lang}) còn trên màn hình: ${left.join(', ')} (chưa dịch trong scene, dòng chữ, hay nằm trong cảnh quay màn hình)` });
  }

  const srt = existsSync(join(project, 'video.json')) ? srtFromProject(readJson(join(project, 'video.json'))) : '';
  const outRoot = resolve(o.out ?? join(dir, 'export'));
  const ffmpeg = env.POPOST_FFMPEG || 'ffmpeg';
  const coverAt = Math.min(Math.max(0, o.cover ?? Math.min(1, seconds / 2)), Math.max(0, seconds - 0.05));
  const presets = PRESETS.filter((x) => !o.platforms || o.platforms.includes(x.id));
  const results: PlatformResult[] = [];
  for (const preset of presets) {
    const folder = join(outRoot, preset.id);
    mkdirSync(folder, { recursive: true });
    const checks: Check[] = [];
    if (seconds > preset.maxSeconds) checks.push({ level: 'error', id: 'length', message: `${seconds.toFixed(1)} s vượt giới hạn ${preset.maxSeconds} s của ${preset.label}` });
    else if (preset.recommendSeconds && seconds > preset.recommendSeconds) checks.push({ level: 'warning', id: 'length', message: `${seconds.toFixed(1)} s: ${preset.note}` });
    if (cues.length) checks.push(...unsafeLines(cues, safeArea(o.safe ?? preset.safe), fps));
    const files: string[] = [];
    const name = `${basename(video, '.mp4')}-${preset.id}.mp4`;
    copyFileSync(source, join(folder, name));
    files.push(name);
    const cover = await exec(ffmpeg, ['-v', 'error', '-y', '-ss', String(coverAt), '-i', video, '-frames:v', '1', '-q:v', '2', join(folder, 'cover.jpg')]);
    if (cover.code === 0) files.push('cover.jpg');
    else checks.push({ level: 'note', id: 'cover', message: `không trích được ảnh bìa: ${cover.stderr.trim().split('\n').pop() ?? ''}` });
    if (srt) {
      writeFileSync(join(folder, 'captions.srt'), srt);
      files.push('captions.srt');
    }
    const all = [...shared, ...checks];
    writeFileSync(join(folder, 'post.md'), postMarkdown(preset, all, seconds, post));
    files.push('post.md');
    writeFileSync(join(folder, 'checks.json'), JSON.stringify({ platform: preset.id, video: { width, height, fps, seconds }, safe: o.safe ?? preset.safe, checks: all, ...(c2pa ? { c2pa } : {}) }, null, 2));
    files.push('checks.json');
    results.push({ platform: preset.id, folder, checks, files });
  }
  const errors = [...shared, ...results.flatMap((r) => r.checks)].some((c) => c.level === 'error');
  return { ok: !errors, code: errors ? 1 : 0, video: { width, height, fps, seconds }, platforms: results, shared, ...(c2pa ? { c2pa } : {}) };
};

export const postMarkdown = (preset: Preset, checks: readonly Check[], seconds: number, post?: Post): string => {
  const mark = (l: Level) => (l === 'error' ? 'LỖI' : l === 'warning' ? 'cần xem' : 'ghi chú');
  return [
    `# Đăng lên ${preset.label}`,
    '',
    `Video ${seconds.toFixed(1)} s. Vùng an toàn (ước lượng, px trên khung 1080×1920): trên ${preset.safe[0]}, phải ${preset.safe[1]}, dưới ${preset.safe[2]}, trái ${preset.safe[3]}; xem thử trên app trước khi đăng.`,
    '',
    '## Nội dung bài đăng',
    '',
    `- Tiêu đề / dòng đầu: ${post?.title?.trim() || 'TODO'}`,
    `- Mô tả: ${post?.description?.trim() || 'TODO'}`,
    `- Hashtag: ${post?.hashtags?.trim() || 'TODO'}`,
    '- Ảnh bìa: cover.jpg (đổi bằng rk export --cover <giây>)',
    '',
    '## Kiểm tra',
    '',
    ...(checks.length ? checks.map((c) => `- [${mark(c.level)}] ${c.message}`) : ['- Không có cảnh báo.']),
    '',
    '## Trước khi đăng',
    '',
    '- [ ] Xem bản cuối trên điện thoại, cả âm thanh',
    '- [ ] Nhãn nội dung AI đã bật nếu video có cảnh sinh bằng AI',
    '- [ ] Nhạc được phép dùng trên nền tảng này',
    '- [ ] Không còn thương hiệu, khuôn mặt hay câu chữ của video mẫu',
    '',
  ].join('\n');
};
