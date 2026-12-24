/**
 * `rk animatic` (P0-5): a draft of the remake before any paid clip exists. Every footage file the fill names but the
 * project does not have yet gets a labelled placeholder clip (a captured HTML card, long enough for every shot that plays
 * it), then popost fills and renders the draft. The user reviews timing, captions and effects on the draft, and the
 * placeholders are replaced by the real clips later under the same file names. Nothing is generated or charged.
 *
 * Placeholders are recorded in <project>/.rk/placeholders.json, so a later command can tell them from real footage.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Runner } from './popost';
import type { TemplateInfo } from './template';

/** Placeholder clips are made at this rate: the rate generated clips usually have, so `in` frames mean the same. */
export const PLACEHOLDER_FPS = 24;

export interface Placeholder {
  /** the path the fill names, relative to the project */
  readonly file: string;
  /** the shots (0-based) that play it */
  readonly shots: readonly number[];
  readonly seconds: number;
  readonly width: number;
  readonly height: number;
  /** what the shots show, from the reading, for the label */
  readonly label: string;
  /** sha256 of the placeholder file as captured: a file with other bytes at that path is real footage */
  readonly sha256?: string;
}

export const fileSha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every footage file of the fill that is missing from the project, with the seconds its shots need from it. */
export const planPlaceholders = (fill: unknown, tpl: TemplateInfo, exists: (file: string) => boolean): Placeholder[] => {
  const shots = isObj(fill) && Array.isArray(fill.shots) ? fill.shots : [];
  const byFile = new Map<string, { shots: number[]; end: number; prevEnd: number }>();
  shots.forEach((s, i) => {
    if (!isObj(s) || typeof s.footage !== 'string') return;
    const shotSeconds = tpl.shots[i]?.seconds ?? 0;
    const speed = typeof s.speed === 'number' && s.speed > 0 ? s.speed : 1;
    const e = byFile.get(s.footage) ?? { shots: [], end: 0, prevEnd: 0 };
    const start = s.in === 'continue' ? e.prevEnd : typeof s.in === 'number' ? s.in / PLACEHOLDER_FPS : 0;
    const end = start + shotSeconds * speed;
    e.shots.push(i);
    e.prevEnd = end;
    e.end = Math.max(e.end, end);
    byFile.set(s.footage, e);
  });
  const width = 720;
  const height = Math.round((width * tpl.canvas.height) / tpl.canvas.width / 2) * 2;
  return [...byFile.entries()]
    .filter(([file]) => !exists(file))
    .map(([file, e]) => ({
      file,
      shots: e.shots,
      // a little longer than needed, so the last frame is never held; at least 2 s
      seconds: Math.max(2, Math.ceil((e.end + 0.5) * 10) / 10),
      width,
      height,
      label: [...new Set(e.shots.map((i) => tpl.shots[i]?.layout).filter(Boolean))].join(' · ') || 'cảnh quay',
    }));
};

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/** The card a placeholder shows: what it stands for, which shots, and that it is not the real clip. */
export const placeholderHtml = (p: Placeholder): string => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><style>
html,body{margin:0;width:${p.width}px;height:${p.height}px;overflow:hidden;background:#3a3f47;color:#fff;font-family:"Helvetica Neue",Arial,sans-serif}
.box{position:absolute;left:48px;right:48px;top:50%;transform:translateY(-50%);text-align:center}
.a{font-weight:700;font-size:40px;line-height:1.3;letter-spacing:.04em}.f{margin-top:14px;font-size:24px;color:#c9ced6}
.b{margin-top:20px;font-size:26px;line-height:1.4;color:#d4ff3a}.c{margin-top:26px;font-size:20px;letter-spacing:.14em;color:#aab2bd}
.stripe{position:absolute;left:0;right:0;height:14px;background:repeating-linear-gradient(45deg,#d4ff3a 0 18px,#3a3f47 18px 36px)}
</style></head><body><div class="stripe" style="top:0"></div><div class="stripe" style="bottom:0"></div>
<div class="box"><div class="a">PLACEHOLDER</div><div class="f">${esc(p.file)} · cảnh ${p.shots.map((i) => i + 1).join(', ')}</div>
<div class="b">${esc(p.label)}</div><div class="c">THAY BẰNG CLIP THẬT TRƯỚC KHI GIAO</div></div></body></html>`;

export interface AnimaticOptions {
  /** the work directory: holds template/, fill.json and project/ unless given otherwise */
  readonly dir: string;
  readonly template?: string;
  readonly fill?: string;
  readonly project?: string;
  readonly out?: string;
}

export interface AnimaticResult {
  readonly ok: boolean;
  readonly placeholders: readonly Placeholder[];
  readonly draft?: string;
  readonly frames?: number;
  readonly error?: string;
  readonly next?: string;
}

const inside = (base: string, p: string): boolean => {
  const r = relative(base, p);
  return r !== '' && !r.startsWith('..') && !isAbsolute(r);
};

export const animatic = async (run: Runner, env: NodeJS.ProcessEnv, tpl: TemplateInfo, o: AnimaticOptions): Promise<AnimaticResult> => {
  const dir = resolve(o.dir);
  const templateDir = resolve(dir, o.template ?? 'template');
  const fillPath = resolve(dir, o.fill ?? 'fill.json');
  const project = resolve(dir, o.project ?? 'project');
  const out = resolve(dir, o.out ?? 'draft-animatic.mp4');
  const fill = JSON.parse(readFileSync(fillPath, 'utf8')) as unknown;

  const placeholders = planPlaceholders(fill, tpl, (f) => existsSync(resolve(project, f)));
  const made: Placeholder[] = [];
  for (const p of placeholders) {
    const target = resolve(project, p.file);
    if (!inside(project, target)) return { ok: false, placeholders, error: `footage ${p.file} lies outside the project; rk writes placeholders only inside it` };
    const page = join(project, '.rk', 'placeholders', `${p.file.replace(/[^\w.-]+/g, '_')}.html`);
    const plan = `${page}.plan.json`;
    mkdirSync(dirname(page), { recursive: true });
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(page, placeholderHtml(p));
    writeFileSync(plan, JSON.stringify([{ hold: Math.round(p.seconds * PLACEHOLDER_FPS) }]));
    const cap = await run(['video', 'capture', `file://${page}`, '--size', `${p.width}x${p.height}`, '--fps', String(PLACEHOLDER_FPS), '--plan', plan, '--out', target], { env, timeoutMs: 300_000 });
    if (cap.code !== 0) return { ok: false, placeholders, error: `capturing the placeholder ${p.file} failed: ${cap.stderr.trim() || cap.stdout.trim()}` };
    // the fingerprint of the placeholder, kept beside its page too, so it is recognised even if the record is lost
    const sha256 = fileSha256(target);
    made.push({ ...p, sha256 });
    writeFileSync(`${page.slice(0, -'.html'.length)}.sha256`, `${sha256}\n`);
  }
  if (made.length) {
    const record = join(project, '.rk', 'placeholders.json');
    const previous = existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as Placeholder[]) : [];
    const merged = [...previous.filter((x) => !made.some((p) => p.file === x.file)), ...made];
    writeFileSync(record, JSON.stringify(merged, null, 2));
  }

  const filled = await run(['video', 'template', 'fill', templateDir, '--fill', fillPath, '--out', project], { env, timeoutMs: 600_000 });
  if (filled.code !== 0) return { ok: false, placeholders, error: `popost video template fill failed: ${filled.stdout.trim() || filled.stderr.trim()}` };
  const rendered = await run(['video', 'render', project, '--out', out], { env, timeoutMs: 1_800_000 });
  const r = isObj(rendered.json) ? rendered.json : {};
  if (rendered.code !== 0 || r.ok !== true) return { ok: false, placeholders, error: `popost video render failed: ${rendered.stdout.trim() || rendered.stderr.trim()}` };
  return {
    ok: true,
    placeholders: made,
    draft: out,
    frames: typeof r.frames === 'number' ? r.frames : undefined,
    next: placeholders.length
      ? `Bản nháp có ${placeholders.length} clip giữ chỗ: không giao bản này. Xem trong Studio: popost video preview "${project}" --edit. Khi có clip thật, đặt đúng tên file rồi fill và render lại.`
      : 'Không còn clip giữ chỗ: đây là bản render đầy đủ, vẫn cần soi lại từng cảnh trước khi giao.',
  };
};
