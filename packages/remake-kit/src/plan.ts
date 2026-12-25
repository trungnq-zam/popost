/**
 * `rk plan [work-dir]` (P1-1, second of the three commands): from a reference whose reading the agent has completed
 * (ref/elements.json with no TODO left, the checks passing), saves the template and writes the plan of the remake:
 * fill.draft.json (where each shot's picture comes from, clips grouped by the chosen cost tier, caption places marked
 * TODO with their limits), starter scenes for the designed shots, and PLAN.md. Nothing is generated or charged.
 *
 * `rk animatic --fill fill.draft.json` previews it at once: every clip and capture still missing gets a placeholder.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { todosLeft } from './draft';
import type { Runner } from './popost';
import { clipsPerRun, clipsPerShot, parseModels, quote, type Clip, type ModelInfo, type Quote } from './quote';
import { parseTemplate, type TemplateInfo } from './template';

export type Tier = 'free' | 'budget' | 'premium';

export interface CaptionSlot {
  readonly index: number;
  readonly seconds: number;
  readonly latin: number;
  readonly cjk: number;
  readonly example: string;
  /** false: a line the reference only said (spoken, not drawn) */
  readonly shown: boolean;
  /** 'on-camera': a person in a clip says it */
  readonly speech?: string;
}

export interface Slots {
  readonly captions: readonly CaptionSlot[];
  /** how many word places each shot has (titles the reference laid over the picture) */
  readonly words: readonly number[];
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const nn = (i: number): string => String(i + 1).padStart(2, '0');

/** The slots of `popost video template show`. */
export const parseSlots = (show: unknown): Slots => {
  const slots = isObj(show) && isObj(show.slots) ? show.slots : {};
  const caps = isObj(slots.captions) && Array.isArray(slots.captions.lines) ? slots.captions.lines.filter(isObj) : [];
  const shots = Array.isArray(slots.shots) ? slots.shots.filter(isObj) : [];
  return {
    captions: caps.map((l, index) => {
      const max = isObj(l.max) ? l.max : {};
      const ex = isObj(l.example) ? l.example : {};
      return {
        index,
        seconds: Number(l.seconds) || 0,
        latin: Number(max.latin) || 0,
        cjk: Number(max.cjk) || 0,
        example: String(ex.text ?? ''),
        shown: l.shown !== false,
        speech: typeof l.speech === 'string' ? l.speech : undefined,
      };
    }),
    words: shots.map((s) => (Array.isArray(s.words) ? s.words.length : 0)),
  };
};

/** The colour of a shot's ground, from the reading of its layers or the measured note; a dark default otherwise. */
export const groundOf = (shot: unknown): string => {
  const s = isObj(shot) ? shot : {};
  const el = isObj(s.elements) ? s.elements : {};
  const ground = (Array.isArray(el.design) ? el.design.filter(isObj) : []).find((l) => l.kind === 'ground');
  const hex = /#[0-9a-f]{6}\b/i.exec(`${String(ground?.look ?? '')} ${String(s.note ?? '')}`);
  return hex ? hex[0] : '#101014';
};

/** A starter scene for a designed shot: the canvas and its ground, marked so `rk todo` reports it until it is designed. */
export const starterScene = (i: number, width: number, height: number, ground: string, layout?: string): string => `<!doctype html>
<html><head><meta charset="utf-8">
<!-- rk-todo: design shot ${i + 1} from ref/elements.json (layout, layers, motion); this starter only holds its place -->
<style>
  html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${ground}; }
  .todo { position: absolute; left: 0; top: ${Math.round(height * 0.08)}px; width: ${width}px; text-align: center;
          font: 600 ${Math.round(height * 0.022)}px/1.4 "Helvetica Neue", Arial, sans-serif; color: rgba(127, 127, 127, 0.55); }
</style></head>
<body><div class="todo">scene ${i + 1} · ${(layout ?? 'designed shot').replace(/[<>&]/g, '')}</div></body></html>
`;

export interface PlanShot {
  readonly index: number;
  readonly seconds: number;
  readonly need: string;
  readonly fill: Json;
  readonly source: 'clip' | 'capture' | 'scene';
  readonly file: string;
  readonly layout?: string;
}

export interface FillDraft {
  readonly fill: Json;
  readonly shots: readonly PlanShot[];
  readonly clips: readonly (Clip & { readonly file: string })[];
  readonly scenes: readonly { readonly path: string; readonly html: string }[];
}

/** Where each shot's picture comes from at a tier, and the fill that says so. */
export const buildFillDraft = (tpl: TemplateInfo, rawShots: readonly unknown[], slots: Slots, tier: Tier, model: ModelInfo): FillDraft => {
  const clipShots = tier === 'free' ? [] : tier === 'premium' ? clipsPerShot(tpl.shots, model) : clipsPerRun(tpl.shots, model);
  const clips = clipShots.map((c) => ({ ...c, file: `assets/clip-${nn(c.shots[0] as number)}.mp4` }));
  const scenes: { path: string; html: string }[] = [];
  const shots: PlanShot[] = tpl.shots.map((s) => {
    const clip = clips.find((c) => c.shots.includes(s.index));
    const words = slots.words[s.index] ?? 0;
    const extra: Json = words ? { words: Array.from({ length: words }, () => '') } : {};
    if (clip) {
      const first = clip.shots[0] === s.index;
      return { index: s.index, seconds: s.seconds, need: s.need, source: 'clip', file: clip.file, layout: s.layout, fill: { footage: clip.file, in: first ? 0 : 'continue', ...extra } };
    }
    if (s.need === 'capture') {
      const file = `assets/capture-${nn(s.index)}.mp4`;
      return { index: s.index, seconds: s.seconds, need: s.need, source: 'capture', file, layout: s.layout, fill: { footage: file, in: 0, ...extra } };
    }
    const path = `scenes/shot-${nn(s.index)}.html`;
    scenes.push({ path, html: starterScene(s.index, tpl.canvas.width, tpl.canvas.height, groundOf(rawShots[s.index]), s.layout) });
    return { index: s.index, seconds: s.seconds, need: s.need, source: 'scene', file: path, layout: s.layout, fill: { scene: path } };
  });
  const fill: Json = {
    shots: shots.map((s) => s.fill),
    captions: slots.captions.map((c) => `TODO ${c.index + 1}`),
    note: `draft written by rk plan (tier ${tier}); replace every TODO, then save it as fill.json`,
  };
  return { fill, shots, clips, scenes };
};

const SOURCE: Record<PlanShot['source'], string> = { clip: 'clip AI', capture: 'quay màn hình', scene: 'scene (đồ hoạ)' };

export const planMarkdown = (name: string, tier: Tier, tpl: TemplateInfo, d: FillDraft, slots: Slots, q: Quote | undefined, music: string[], format?: PlanFormat): string => {
  const out: string[] = [`# Kế hoạch remake: ${name} (mức ${tier})`, ''];
  out.push(`${tpl.shots.length} cảnh, ${(tpl.frames / tpl.canvas.fps).toFixed(2)} s, ${tpl.canvas.width}×${tpl.canvas.height}. Bản nháp fill: \`fill.draft.json\`.`, '');
  if (format) out.push(`Định dạng: ${format.name ?? format.key} (\`${format.id}\`, mẫu \`${format.sample}\`): template lấy từ thư viện, không đọc lại video mẫu.`, '');
  out.push('## Cảnh', '', '| Cảnh | Giây | Nguồn hình | File | Bố cục (từ bản đọc) |', '| --- | --- | --- | --- | --- |');
  for (const s of d.shots) out.push(`| ${s.index + 1} | ${s.seconds.toFixed(2)} | ${SOURCE[s.source]} | \`${s.file}\` | ${(s.layout ?? '').replace(/\|/g, '/')} |`);
  if (d.clips.length) {
    out.push('', '## Clip cần sinh', '', '| File | Cảnh | Giây hiện | Giây yêu cầu |', '| --- | --- | --- | --- |');
    for (const c of d.clips) out.push(`| \`${c.file}\` | ${c.shots.map((i) => i + 1).join(', ')} | ${c.shown} | ${c.seconds} |`);
  }
  out.push('', '## Dòng chữ (thay TODO n trong fill.draft.json)', '', '| # | Giây | Tối đa (Latin / CJK) | Câu của video mẫu | Ghi chú |', '| --- | --- | --- | --- | --- |');
  for (const c of slots.captions) {
    const note = [c.shown ? '' : 'chỉ nói, không hiện', c.speech === 'on-camera' ? 'người trong clip nói' : ''].filter(Boolean).join('; ');
    out.push(`| ${c.index + 1} | ${c.seconds} | ${c.latin} / ${c.cjk} | ${c.example.replace(/\|/g, '/')} | ${note} |`);
  }
  if (music.length) out.push('', '## Nhạc', '', ...music.map((m) => `- ${m}`));
  if (q) {
    const t = q.tiers.find((x) => x.tier === tier);
    out.push('', '## Chi phí ước tính', '', `- Mức ${tier}: ${t?.credits ?? 0} credits${t?.clips.length ? ` (${t.clips.length} clip, ${t.seconds} s, ${t.resolution}, ${q.model.id})` : ''}; số dư: ${q.balance ?? 'chưa kết nối'}.`);
    out.push('- Ước tính để chọn mức; popost báo giá chính xác từng clip trước khi sinh và chỉ chạy khi người dùng đồng ý.');
  }
  out.push('', '## Việc tiếp theo', '');
  out.push('1. Viết dòng chữ mới thay từng `TODO n` trong `fill.draft.json`, trong giới hạn ký tự ở bảng trên.');
  if (d.shots.some((s) => s.source === 'capture')) out.push('2. Quay các cảnh màn hình bằng `popost video capture <trang> --plan <plan.json> --out project/<file>` (bảng Cảnh).');
  if (d.scenes.length) out.push(`3. Thiết kế ${d.scenes.length} scene trong \`project/scenes/\` theo \`ref/elements.json\` (scene khởi đầu chỉ giữ chỗ).`);
  out.push('4. Xem bản nháp ngay: `rk animatic --fill fill.draft.json` (clip và capture còn thiếu có clip giữ chỗ).');
  out.push('5. Khi xong: lưu thành `fill.json`, `rk todo .` phải sạch, rồi sinh clip (Sprint 5: `rk make`).');
  return out.join('\n') + '\n';
};

export interface PlanOptions {
  readonly dir: string;
  readonly tier?: Tier;
  readonly name?: string;
  /** use this saved template; skips the reading checks and the save */
  readonly template?: string;
  readonly model?: string;
  /** the format of the library the template came from (rk plan --format): kept in plan.json for the report and the learning loop */
  readonly format?: PlanFormat;
}

export interface PlanFormat {
  readonly id: string;
  readonly sample: string;
  readonly key: string;
  readonly name?: string;
}

export interface PlanResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly left?: readonly string[];
  readonly files?: readonly string[];
  readonly tier?: Tier;
  readonly clips?: number;
  readonly captions?: number;
  readonly scenes?: number;
  readonly format?: PlanFormat;
  readonly next?: readonly string[];
}

const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8')) as unknown;

/** The checks the reading must pass before a template is saved from it. */
export const gates = async (run: Runner, env: NodeJS.ProcessEnv, dir: string): Promise<PlanResult | null> => {
  const ref = join(dir, 'ref');
  const elements = join(ref, 'elements.json');
  if (!existsSync(elements)) {
    return { ok: false, code: 1, error: 'chưa có ref/elements.json', next: ['Sửa ref/elements.draft.json theo khung hình rồi lưu thành ref/elements.json (rk analyze đã viết bản nháp).'] };
  }
  const todos = todosLeft(readJson(elements));
  if (todos.length) return { ok: false, code: 1, error: `ref/elements.json còn ${todos.length} chỗ TODO`, left: todos.slice(0, 12), next: ['Điền hết các chỗ TODO theo khung hình (rk todo ref liệt kê đủ).'] };
  const check = await run(['video', 'elements', 'check', ref], { env });
  const cj = isObj(check.json) ? check.json : {};
  if (cj.ok !== true || Number(cj.errors) > 0) {
    const problems = (Array.isArray(cj.problems) ? cj.problems.filter(isObj) : []).filter((p) => p.level === 'error').map((p) => `${String(p.at)}: ${String(p.message)}`);
    return { ok: false, code: 1, error: 'popost video elements check chưa qua', left: problems.slice(0, 12), next: ['Sửa từng lỗi theo "fix" của popost video elements check ref.'] };
  }
  const speechFile = join(ref, 'speech.json');
  const speech = existsSync(speechFile) ? readJson(speechFile) : undefined;
  if (!isObj(speech) || speech.confirmed !== true) {
    return { ok: false, code: 1, error: 'loại lời nói chưa được xác nhận', next: ['popost video speech-kind show ref, rồi popost video speech-kind confirm ref --narration ... / --on-camera ...'] };
  }
  const rep = await run(['video', 'replication', 'check', ref, '--reference', join(dir, 'reference.mp4')], { env });
  const rj = isObj(rep.json) ? rep.json : {};
  if (rj.ready !== true) {
    const left = (Array.isArray(rj.problems) ? rj.problems : Array.isArray(rj.left) ? rj.left : []).filter(isObj).map((p) => `${String(p.at)}: ${String(p.message)}`);
    return { ok: false, code: 1, error: 'hợp đồng replication chưa sẵn sàng', left: left.slice(0, 12), next: ['Hoàn tất ref/replication.json (popost video replication schema), gắn bằng chứng (replication evidence), rồi popost video replication check ref --reference reference.mp4.'] };
  }
  return null;
};

export const plan = async (run: Runner, env: NodeJS.ProcessEnv, o: PlanOptions): Promise<PlanResult> => {
  const dir = resolve(o.dir);
  const tier: Tier = o.tier ?? 'budget';
  let templateDir = o.template ? resolve(dir, o.template) : join(dir, 'template');
  if (!o.template) {
    const gate = await gates(run, env, dir);
    if (gate) return gate;
    const name = o.name ?? 'remake';
    const saved = await run(['video', 'template', 'save', join(dir, 'ref'), '--out', templateDir, '--name', name], { env, timeoutMs: 600_000 });
    if (saved.code !== 0 || (isObj(saved.json) && saved.json.ok === false)) return { ok: false, code: 1, error: `popost video template save failed: ${saved.stdout.trim() || saved.stderr.trim()}` };
  } else templateDir = resolve(dir, o.template);

  const rawTemplate = readJson(join(templateDir, 'template.json'));
  const tpl = parseTemplate(rawTemplate);
  const rawShots = isObj(rawTemplate) && Array.isArray(rawTemplate.shots) ? rawTemplate.shots : [];
  const [show, models, account] = await Promise.all([
    run(['video', 'template', 'show', templateDir], { env }),
    run(['video', 'generate', '--models'], { env }),
    run(['account'], { env }),
  ]);
  if (show.code !== 0) return { ok: false, code: 1, error: `popost video template show failed: ${show.stdout.trim() || show.stderr.trim()}` };
  const slots = parseSlots(show.json);
  const parsed = parseModels(models.json);
  const model = (o.model ? parsed.find((m) => m.id === o.model) : parsed.find((m) => m.isDefault) ?? parsed[0]) ?? { id: 'unknown', isDefault: true, min: 4, max: 15, prices: [] };
  const draft = buildFillDraft(tpl, rawShots, slots, tier, model);

  const project = join(dir, 'project');
  const written: string[] = ['fill.draft.json', 'PLAN.md', 'plan.json'];
  for (const s of draft.scenes) {
    const p = join(project, s.path);
    if (existsSync(p)) continue; // never overwrite a scene the agent designed
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, s.html);
    written.push(`project/${s.path}`);
  }
  writeFileSync(join(dir, 'fill.draft.json'), JSON.stringify(draft.fill, null, 2));

  const music: string[] = [];
  if (existsSync(join(dir, 'ref', 'sound.json'))) {
    const mp = await run(['video', 'music', 'plan', '--project', project, '--reading', join(dir, 'ref')], { env });
    const mj = isObj(mp.json) ? mp.json : {};
    if (Array.isArray(mj.show)) music.push(...mj.show.map(String));
  }
  let q: Quote | undefined;
  if (parsed.length) {
    const acc = isObj(account.json) && isObj(account.json.credits) ? account.json.credits : undefined;
    q = quote(tpl, parsed, { model: model.id, balance: acc && typeof acc.balance === 'number' ? acc.balance : null });
  }
  const name = o.name ?? (isObj(rawTemplate) && typeof rawTemplate.name === 'string' ? rawTemplate.name : 'remake');
  writeFileSync(join(dir, 'PLAN.md'), planMarkdown(name, tier, tpl, draft, slots, q, music, o.format));
  const result: PlanResult = {
    ok: true,
    code: 0,
    tier,
    files: written,
    clips: draft.clips.length,
    captions: slots.captions.length,
    scenes: draft.scenes.length,
    ...(o.format ? { format: o.format } : {}),
    next: [`Đọc ${join(dir, 'PLAN.md')}.`, 'Xem bản nháp ngay: rk animatic --fill fill.draft.json', 'Thay các TODO, lưu thành fill.json, rk todo . phải sạch.'],
  };
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ ...result, clipFiles: draft.clips, shots: draft.shots.map(({ fill: _f, ...s }) => s) }, null, 2));
  return result;
};
