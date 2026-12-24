/**
 * `rk variants [work-dir] --file variants.json` (P1-4): several versions of one remake for A/B tests (another hook,
 * another closing line, other slots) that reuse every clip already made, so they cost no credits. Each variant is a copy
 * of the project (caches left out) filled with fill.json plus the variant's changes, checked and rendered on its own;
 * a sheet shows the variants side by side at their first caption.
 *
 * variants.json: [{ "name": "hook-b", "captions": { "1": "new first line" }, "slots": { "3": { "offer1": "..." } } }]
 * captions are by number (1 = the first caption); slots by shot number, merged into that shot's scene slots (or its
 * overlay's when the shot is footage with an overlay).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { todosLeft } from './draft';
import { isPlaceholder } from './make';
import type { Runner } from './popost';

export interface Variant {
  readonly name: string;
  readonly captions?: Readonly<Record<string, string>>;
  readonly slots?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export const parseVariants = (json: unknown): { variants: Variant[]; problems: string[] } => {
  const problems: string[] = [];
  if (!Array.isArray(json) || !json.length) return { variants: [], problems: ['variants.json: một danh sách các biến thể'] };
  const names = new Set<string>();
  const variants = json.map((v, i): Variant => {
    if (!isObj(v)) {
      problems.push(`[${i}]: phải là object`);
      return { name: `v${i + 1}` };
    }
    const name = typeof v.name === 'string' ? v.name.trim() : '';
    if (!/^[\w.-]{1,40}$/.test(name)) problems.push(`[${i}].name: chữ, số, - _ . (tối đa 40)`);
    if (names.has(name)) problems.push(`[${i}].name: trùng "${name}"`);
    names.add(name);
    if (v.captions !== undefined && !(isObj(v.captions) && Object.entries(v.captions).every(([k, t]) => /^\d+$/.test(k) && typeof t === 'string'))) problems.push(`[${i}].captions: { "<số thứ tự>": "dòng mới" }`);
    if (v.slots !== undefined && !(isObj(v.slots) && Object.entries(v.slots).every(([k, s]) => /^\d+$/.test(k) && isObj(s) && Object.values(s).every((x) => typeof x === 'string')))) problems.push(`[${i}].slots: { "<số cảnh>": { "<tên slot>": "chữ" } }`);
    return { name, captions: isObj(v.captions) ? (v.captions as Record<string, string>) : undefined, slots: isObj(v.slots) ? (v.slots as Record<string, Record<string, string>>) : undefined };
  });
  problems.push(...todosLeft(json));
  return { variants, problems };
};

/** The fill of one variant: fill.json with its captions and slots changed. */
export const variantFill = (fill: Json, v: Variant): { fill: Json; problems: string[] } => {
  const problems: string[] = [];
  const captions = Array.isArray(fill.captions) ? [...fill.captions] : [];
  for (const [k, text] of Object.entries(v.captions ?? {})) {
    const i = Number(k) - 1;
    if (i < 0 || i >= captions.length) problems.push(`${v.name}: không có dòng chữ ${k} (có ${captions.length})`);
    else captions[i] = text;
  }
  const shots = (Array.isArray(fill.shots) ? fill.shots : []).map((s) => (isObj(s) ? { ...s } : s)) as Json[];
  for (const [k, slots] of Object.entries(v.slots ?? {})) {
    const i = Number(k) - 1;
    const shot = shots[i];
    if (!shot) {
      problems.push(`${v.name}: không có cảnh ${k}`);
      continue;
    }
    if (typeof shot.scene === 'string') shot.slots = { ...(isObj(shot.slots) ? shot.slots : {}), ...slots };
    else if (isObj(shot.overlay)) shot.overlay = { ...shot.overlay, slots: { ...(isObj(shot.overlay.slots) ? shot.overlay.slots : {}), ...slots } };
    else problems.push(`${v.name}: cảnh ${k} không có scene hay overlay để nhận slot`);
  }
  return { fill: { ...fill, captions, shots, note: `variant ${v.name} of fill.json (rk variants)` }, problems };
};

export interface VariantResult {
  readonly name: string;
  readonly ok: boolean;
  readonly video?: string;
  readonly error?: string;
}

export interface VariantsResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly left?: readonly string[];
  readonly variants?: readonly VariantResult[];
  readonly sheet?: string;
  readonly next?: readonly string[];
}

const lastLines = (s: string, n = 4): string => s.trim().split('\n').slice(-n).join(' ');

export const variants = async (run: Runner, env: NodeJS.ProcessEnv, o: { dir: string; file?: string }): Promise<VariantsResult> => {
  const work = resolve(o.dir);
  const project = join(work, 'project');
  const template = join(work, 'template');
  const file = resolve(work, o.file ?? 'variants.json');
  if (!existsSync(file)) return { ok: false, code: 1, error: `không có ${file}`, next: ['Viết variants.json: [{ "name": "hook-b", "captions": { "1": "câu mở đầu khác" } }]'] };
  const fillPath = join(work, 'fill.json');
  if (!existsSync(fillPath) || !existsSync(join(project, 'video.json'))) return { ok: false, code: 1, error: 'cần fill.json và một project đã dựng (rk make)' };
  const { variants: list, problems } = parseVariants(JSON.parse(readFileSync(file, 'utf8')) as unknown);
  if (problems.length) return { ok: false, code: 1, error: 'variants.json chưa dùng được', left: problems };
  const fill = JSON.parse(readFileSync(fillPath, 'utf8')) as Json;

  // the variants reuse the clips: they must be real ones, not placeholders of rk animatic
  const footage = [...new Set((Array.isArray(fill.shots) ? fill.shots.filter(isObj) : []).map((s) => s.footage).filter((f): f is string => typeof f === 'string'))];
  const notReal = footage.filter((f) => !existsSync(join(project, f)) || isPlaceholder(project, f));
  if (notReal.length) return { ok: false, code: 1, error: 'còn footage chưa có thật: biến thể chỉ dùng lại clip đã có', left: notReal, next: ['rk make cho tới khi có đủ clip, rồi chạy lại rk variants.'] };

  const fills = list.map((v) => ({ v, ...variantFill(fill, v) }));
  const bad = fills.flatMap((f) => f.problems);
  if (bad.length) return { ok: false, code: 1, error: 'biến thể không khớp fill.json', left: bad };

  const results: VariantResult[] = [];
  const frames: { name: string; file: string }[] = [];
  for (const { v, fill: vf } of fills) {
    const vdir = join(work, 'variants', v.name);
    const vproject = join(vdir, 'project');
    mkdirSync(vdir, { recursive: true });
    cpSync(project, vproject, { recursive: true, filter: (src) => !/[\\/](\.cache|\.studio|renders?)([\\/]|$)/.test(src.slice(project.length)) });
    const vfill = join(vdir, 'fill.json');
    writeFileSync(vfill, JSON.stringify(vf, null, 2));
    const check = await run(['video', 'template', 'check', template, '--fill', vfill, '--assets', vproject], { env, timeoutMs: 300_000 });
    const cj = isObj(check.json) ? check.json : {};
    if (cj.ok === false) {
      const errs = (Array.isArray(cj.problems) ? cj.problems.filter(isObj) : []).filter((p) => p.level === 'error').map((p) => String(p.message));
      results.push({ name: v.name, ok: false, error: `template check: ${errs.slice(0, 3).join(' | ') || lastLines(check.stdout)}` });
      continue;
    }
    const steps: [string, string[]][] = [
      ['template fill', ['video', 'template', 'fill', template, '--fill', vfill, '--out', vproject]],
      ['sfx place', ['video', 'sfx', 'place', vproject]],
      ['preflight', ['video', 'preflight', vproject]],
    ];
    let failed: string | undefined;
    for (const [label, args] of steps) {
      const r = await run(args, { env, timeoutMs: 900_000 });
      const j = isObj(r.json) ? r.json : {};
      if (r.code !== 0 || j.ok === false) {
        const errs = (Array.isArray(j.problems) ? j.problems.filter(isObj) : []).filter((p) => p.level === 'error').map((p) => String(p.message));
        failed = `${label}: ${errs.slice(0, 3).join(' | ') || lastLines(r.stdout || r.stderr)}`;
        break;
      }
    }
    if (failed) {
      results.push({ name: v.name, ok: false, error: failed });
      continue;
    }
    const out = join(vdir, `${v.name}.mp4`);
    const rendered = await run(['video', 'render', vproject, '--out', out], { env, timeoutMs: 3_600_000 });
    const rj = isObj(rendered.json) ? rendered.json : {};
    if (rendered.code !== 0 || rj.ok !== true) {
      results.push({ name: v.name, ok: false, error: `render: ${lastLines(rendered.stdout || rendered.stderr)}` });
      continue;
    }
    results.push({ name: v.name, ok: true, video: out });
    // the frame at the first caption, for the sheet
    const video = JSON.parse(readFileSync(join(vproject, 'video.json'), 'utf8')) as Json;
    const cue = (Array.isArray(video.tracks) ? video.tracks.filter(isObj) : []).filter((t) => t.type === 'caption').flatMap((t) => (Array.isArray(t.cues) ? t.cues.filter(isObj) : []))[0];
    const fps = isObj(video.canvas) ? Number(video.canvas.fps) || 30 : 30;
    const at = cue && isObj(cue.during) ? (Number(cue.during.from) + Number(cue.during.to)) / 2 / fps : 0.5;
    const look = await run(['video', 'look', out, '--at', at.toFixed(2), '--out', join(vdir, 'look')], { env, timeoutMs: 120_000 });
    if (look.code === 0 && existsSync(join(vdir, 'look', 'at-01.jpg'))) frames.push({ name: v.name, file: join(vdir, 'look', 'at-01.jpg') });
  }
  let sheet: string | undefined;
  if (frames.length > 1) {
    const s = await run(['sheet', '--files', ...frames.map((f) => f.file), '--labels', frames.map((f) => f.name).join(','), '--out', join(work, 'variants', 'sheet.jpg')], { env });
    if (s.code === 0) sheet = join(work, 'variants', 'sheet.jpg');
  }
  const ok = results.every((r) => r.ok);
  return {
    ok,
    code: ok ? 0 : 1,
    variants: results,
    sheet,
    next: [
      'Mỗi biến thể vẫn cần được xem hết các cảnh như bản chính trước khi đăng (popost video look <file> --out ...).',
      'Xuất từng bản: rk export variants/<tên>/<tên>.mp4 --dir variants/<tên>',
    ],
  };
};
