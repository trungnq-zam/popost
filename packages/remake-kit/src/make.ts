/**
 * `rk make [work-dir]` (P1-1, third of the three commands): from a finished plan (fill.json with no TODO, captures
 * recorded, scenes designed) to a rendered video, one stage per run, never spending without the user's yes:
 *
 * 1. no requests.json yet: writes requests.draft.json, one request per clip of plan.json with its file, seconds and
 *    aspect, and a prompt frame drawn from the reading (TODO for the new content); stops.
 * 2. requests.json without TODO: sets aside the placeholders of rk animatic that stand where a clip goes (popost would
 *    take them for clips already made), checks it (`video materials --check`) and builds the one message for the user
 *    (`video inputs show`: every prompt, model, seconds, credits, the input sheet); stops with exit code 3.
 * 3. `--agreed "<the user's words>"` records their answer (`video inputs confirm`); with `--confirm --max-credits N`
 *    the clips are made within N, then fill, the reference's own music when that is the plan, sound effects, preflight and the render.
 *
 * When every clip is already there (made before, or the user's own footage), the run goes straight to the build, which
 * costs nothing. Exit codes: 0 rendered, 1 something to do or fix, 3 waiting for the user's yes, 4 clips still being made.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileSha256 } from './animatic';
import { todosLeft } from './draft';
import { popostCommand, type Runner } from './popost';
import { todoReport } from './todo';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8')) as unknown;
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

export const aspectOf = (width: number, height: number): string => {
  const g = gcd(width, height) || 1;
  return `${width / g}:${height / g}`;
};

export interface ClipPlan {
  readonly file: string;
  readonly shots: readonly number[];
  readonly shown: number;
  readonly seconds: number;
}

/** What the reading says each shot shows, for the prompt frame. */
const describeShot = (shot: unknown): string => {
  const el = isObj(shot) && isObj(shot.elements) ? shot.elements : {};
  const content = (Array.isArray(el.content) ? el.content.filter(isObj) : []).filter((l) => ['footage', 'person', 'product', 'screen'].includes(String(l.kind)));
  const parts = content.map((l) => [l.look, l.content, l.moves].filter((x) => typeof x === 'string' && x).join('; '));
  return [typeof el.layout === 'string' ? el.layout : '', ...parts].filter(Boolean).join(' | ') || 'no reading of this shot';
};

/** One request per clip: file, seconds, aspect, and a prompt frame the agent rewrites with the new content. */
export const draftRequests = (clips: readonly ClipPlan[], templateShots: readonly unknown[], canvas: { width: number; height: number }): Json[] =>
  clips.map((c) => {
    const beats = c.shots.map((i, k) => `${c.shots.length > 1 ? `Shot ${k + 1}: ` : ''}TODO the new content of reference shot ${i + 1} [reference: ${describeShot(templateShots[i])}]`);
    return {
      file: c.file,
      prompt: beats.join(' '),
      seconds: c.seconds,
      aspect: aspectOf(canvas.width, canvas.height),
      note: `reference shots ${c.shots.map((i) => i + 1).join(', ')} (${c.shown} s shown)`,
    };
  });

export interface MakeOptions {
  readonly dir: string;
  readonly lang?: string;
  /** the user's own words agreeing to the inputs and their price */
  readonly agreed?: string;
  readonly confirm?: boolean;
  readonly maxCredits?: number;
  readonly noWait?: boolean;
  readonly out?: string;
  /**
   * Only the free steps (rk batch prepare): the one message when clips are to be made, and when nothing is to be made
   * (made before, or a plan of the free tier) stage 'ready' instead of the build.
   */
  readonly quoteOnly?: boolean;
  /** more flags for popost video template fill (rk localize: --speak, and the price of a popost voice) */
  readonly fillArgs?: readonly string[];
}

export interface MakeResult {
  readonly ok: boolean;
  readonly code: number;
  readonly stage: 'blocked' | 'requests' | 'inputs' | 'pending' | 'ready' | 'rendered' | 'failed';
  readonly error?: string;
  readonly left?: readonly string[];
  readonly summary?: string;
  readonly sheets?: readonly string[];
  readonly credits?: number;
  /** items whose price is not known here (a generator of the user's own) */
  readonly unpriced?: number;
  /** what this run spent on clips (popost's net figure for the call), on every result after the clips were sent */
  readonly chargedCredits?: number;
  readonly pending?: readonly string[];
  readonly video?: string;
  readonly review?: unknown;
  readonly next?: readonly string[];
}

const placeholderName = (file: string): string => file.replace(/[^\w.-]+/g, '_');

/**
 * True when the file at <project>/<file> is still the placeholder rk animatic captured there: its bytes match the
 * fingerprint kept in .rk/placeholders.json (or, should that record be lost, beside the placeholder's page). A file the
 * user or a generator put there instead has other bytes and counts as real footage. An old record without a fingerprint
 * falls back to being listed.
 */
export const isPlaceholder = (project: string, file: string): boolean => {
  const at = join(project, file);
  if (!existsSync(at)) return false;
  const record = join(project, '.rk', 'placeholders.json');
  const entry = existsSync(record) ? (readJson(record) as { file: string; sha256?: string }[]).find((p) => p.file === file) : undefined;
  const side = join(project, '.rk', 'placeholders', `${placeholderName(file)}.sha256`);
  const sha = entry?.sha256 ?? (existsSync(side) ? readFileSync(side, 'utf8').trim() : undefined);
  if (sha) return fileSha256(at) === sha;
  return !!entry;
};

/** Moves rk animatic placeholders that stand where a requested clip goes, so popost makes the real clip there. */
export const setPlaceholdersAside = (project: string, files: readonly string[]): string[] => {
  const moved: string[] = [];
  for (const file of files.filter((f) => isPlaceholder(project, f))) {
    const at = join(project, file);
    if (!existsSync(at)) continue;
    const aside = join(project, '.rk', 'placeholders', `${placeholderName(file)}.placeholder.mp4`);
    mkdirSync(dirname(aside), { recursive: true });
    renameSync(at, aside);
    moved.push(file);
  }
  const record = join(project, '.rk', 'placeholders.json');
  if (existsSync(record)) writeFileSync(record, JSON.stringify((readJson(record) as { file: string }[]).filter((x) => !moved.includes(x.file)), null, 2));
  return moved;
};

/** Adds the sound effects `sfx place` put in the project to its audio inventory (replication.audio.json), with their hash. */
export const addEffectsToAudioInventory = (project: string): string[] => {
  const dir = join(project, 'assets', 'sfx');
  if (!existsSync(dir)) return [];
  const file = join(project, 'replication.audio.json');
  const inv = (existsSync(file) ? readJson(file) : { version: 1, items: [] }) as { version: number; items: Json[] };
  const added: string[] = [];
  for (const f of readdirSync(dir).filter((n) => /\.(wav|m4a|mp3|ogg)$/i.test(n)).sort()) {
    const rel = `assets/sfx/${f}`;
    if (inv.items.some((i) => i.file === rel)) continue;
    const sha256 = createHash('sha256').update(readFileSync(join(dir, f))).digest('hex');
    inv.items.push({ file: rel, sha256, kind: 'sound', role: 'effects', speech: 'absent', evidence: [{ kind: 'measured', detail: 'sound effect placed by popost video sfx place on a cue of the scenes or a transition; no speech', file: rel, sha256, media: 'audio' }] });
    added.push(rel);
  }
  if (added.length) writeFileSync(file, JSON.stringify(inv, null, 2));
  return added;
};

const lastLines = (s: string, n = 3): string => s.trim().split('\n').slice(-n).join(' ');

/**
 * A strict replication (the project carries replication.json from its template) needs the map of how the remake does
 * each reference event (replication.plan.json) before preflight passes. rk drafts it from the compiled timeline (every
 * event with its target frames and segment, the reference's visual medium and style) and stops for the agent to write
 * each method and bind its evidence; the sound effects it placed go into the audio inventory by themselves.
 */
export const contractStep = async (run: Runner, env: NodeJS.ProcessEnv, project: string): Promise<MakeResult | null> => {
  const contract = join(project, 'replication.json');
  if (!existsSync(contract)) return null;
  addEffectsToAudioInventory(project);
  const planFile = join(project, 'replication.plan.json');
  if (!existsSync(planFile)) {
    const tl = await run(['video', 'replication', 'timeline', project], { env });
    const t = isObj(tl.json) && isObj(tl.json.timeline) ? tl.json.timeline : {};
    const segments = (Array.isArray(t.segments) ? t.segments.filter(isObj) : []).map((g) => ({ id: String(g.id), start: Number(g.start), end: Number(g.end) }));
    const events = (Array.isArray(t.events) ? t.events.filter(isObj) : []).map((e) => {
      const span = Array.isArray(e.target) ? e.target.map(Number) : [0, 1];
      const seg = segments.find((g) => (span[0] as number) >= g.start && (span[0] as number) < g.end);
      const crosses = seg && (span[1] as number) > seg.end;
      return {
        id: String(e.id),
        ...(seg ? { segment: seg.id } : {}),
        span,
        method: `TODO how the remake does this event${crosses ? ` (it runs past ${seg.id} into the next segment: if preflight refuses the span, split the event in the reference contract)` : ''}`,
        evidence: [],
      };
    });
    const ref = readJson(contract) as Json;
    const visual = isObj(ref.visual) ? ref.visual : {};
    writeFileSync(join(project, 'replication.plan.draft.json'), JSON.stringify({ version: 1, visual: { medium: visual.medium ?? 'TODO', style: visual.style ?? [], evidence: [] }, events }, null, 2));
    return {
      ok: false,
      code: 1,
      stage: 'blocked',
      error: `video tái hiện chặt: cần project/replication.plan.json (bản nháp: replication.plan.draft.json, ${events.length} sự kiện)`,
      next: [
        'Viết "method" cho từng sự kiện (remake làm sự kiện đó thế nào), lưu thành project/replication.plan.json.',
        'Gắn bằng chứng: popost video replication evidence project --file <khung hình của bản nháp> --detail "..." --add plan:visual, và --add plan:event:<id> cho từng sự kiện.',
        'Chạy lại rk make.',
      ],
    };
  }
  const todos = todosLeft(readJson(planFile));
  if (todos.length) return { ok: false, code: 1, stage: 'blocked', error: `project/replication.plan.json còn ${todos.length} chỗ TODO`, left: todos.slice(0, 12) };
  return null;
};

export const make = async (run: Runner, env: NodeJS.ProcessEnv, o: MakeOptions): Promise<MakeResult> => {
  const dir = resolve(o.dir);
  const project = join(dir, 'project');
  const template = join(dir, 'template');
  const fillPath = join(dir, 'fill.json');
  const planPath = join(dir, 'plan.json');
  const requestsPath = join(dir, 'requests.json');

  // the plan must be finished: fill.json without TODO, every starter scene designed
  if (!existsSync(planPath) || !existsSync(join(template, 'template.json'))) return { ok: false, code: 1, stage: 'blocked', error: 'chưa có plan.json hoặc template/: chạy rk plan trước' };
  if (!existsSync(fillPath)) return { ok: false, code: 1, stage: 'blocked', error: 'chưa có fill.json', next: ['Điền fill.draft.json (dòng chữ, scene) rồi lưu thành fill.json.'] };
  const todo = todoReport(dir);
  if (!todo.ok) return { ok: false, code: 1, stage: 'blocked', error: 'kế hoạch còn chỗ giữ chỗ', left: todo.left, next: ['rk todo . liệt kê đủ; điền xong rồi chạy lại rk make.'] };

  const planJson = readJson(planPath);
  const clips = (isObj(planJson) && Array.isArray(planJson.clipFiles) ? planJson.clipFiles.filter(isObj) : []).map((c) => ({
    file: String(c.file),
    shots: Array.isArray(c.shots) ? c.shots.map(Number) : [],
    shown: Number(c.shown) || 0,
    seconds: Number(c.seconds) || 0,
  }));
  const tplJson = readJson(join(template, 'template.json'));
  const canvas = isObj(tplJson) && isObj(tplJson.canvas) ? { width: Number(tplJson.canvas.width), height: Number(tplJson.canvas.height) } : { width: 1080, height: 1920 };
  const tplShots = isObj(tplJson) && Array.isArray(tplJson.shots) ? tplJson.shots : [];

  // every footage file that is not a clip to make (a capture, the user's footage) must be real by now
  const fill = readJson(fillPath);
  const footage = [...new Set((isObj(fill) && Array.isArray(fill.shots) ? fill.shots.filter(isObj) : []).map((s) => s.footage).filter((f): f is string => typeof f === 'string'))];
  const clipFiles = clips.map((c) => c.file);
  const missing = footage.filter((f) => !clipFiles.includes(f) && (!existsSync(join(project, f)) || isPlaceholder(project, f)));
  if (missing.length) return { ok: false, code: 1, stage: 'blocked', error: 'còn footage chưa có thật (chỉ có clip giữ chỗ hoặc chưa có file)', left: missing, next: ['Quay màn hình (popost video capture ... --out project/<file>) hoặc đặt footage của người dùng vào đúng tên file.'] };

  const genCmd = env.POPOST_GEN_CMD ?? [...popostCommand(env), 'video', 'generate'].join(' ');
  const genv: NodeJS.ProcessEnv = { ...env, POPOST_GEN_CMD: genCmd };
  const toMake = clips.filter((c) => !existsSync(join(project, c.file)) || isPlaceholder(project, c.file));
  if (o.quoteOnly && o.confirm) return { ok: false, code: 2, stage: 'blocked', error: 'quoteOnly không đi cùng --confirm' };
  let charged: number | undefined;

  if (toMake.length) {
    // stage 1: the requests
    if (!existsSync(requestsPath)) {
      writeFileSync(join(dir, 'requests.draft.json'), JSON.stringify(draftRequests(toMake, tplShots, canvas), null, 2));
      return {
        ok: false,
        code: 1,
        stage: 'requests',
        next: [
          `Viết prompt cho ${toMake.length} clip trong requests.draft.json (nội dung mới, giữ hành động, khung hình, nhịp của cảnh mẫu; bỏ phần [reference: ...]), rồi lưu thành requests.json.`,
          'Prompt viết bằng ngôn ngữ người dùng dùng; model, độ phân giải và ngân sách không ghi trong request.',
        ],
      };
    }
    const requests = readJson(requestsPath);
    const reqTodos = todosLeft(requests);
    if (reqTodos.length) return { ok: false, code: 1, stage: 'requests', error: `requests.json còn ${reqTodos.length} chỗ TODO`, left: reqTodos.slice(0, 12) };

    // a placeholder standing where a clip goes would read as the clip already made: popost would neither price nor make it
    // (rk animatic makes them again for a new draft)
    setPlaceholdersAside(project, toMake.map((c) => c.file));
    const check = await run(['video', 'materials', requestsPath, '--out', project, '--template', template, '--check'], { env: genv, timeoutMs: 300_000 });
    if (check.code !== 0 || (isObj(check.json) && check.json.ok === false)) return { ok: false, code: 1, stage: 'requests', error: `popost video materials --check: ${lastLines(check.stdout || check.stderr, 6)}` };

    if (o.agreed && !o.quoteOnly) {
      const conf = await run(['video', 'inputs', 'confirm', project, '--quote', o.agreed], { env: genv });
      if (conf.code !== 0) return { ok: false, code: 1, stage: 'inputs', error: `popost video inputs confirm: ${lastLines(conf.stdout || conf.stderr)}`, next: ['Chạy rk make (không --agreed) để dựng lại bảng duyệt rồi hỏi lại người dùng.'] };
    }

    if (!o.confirm) {
      // stage 2: the one message for the user (free)
      const args = ['video', 'inputs', 'show', project, '--requests', requestsPath, '--template', template];
      if (o.lang) args.push('--lang', o.lang);
      const show = await run(args, { env: genv, timeoutMs: 600_000 });
      const sj = isObj(show.json) ? show.json : {};
      if (show.code !== 0 && show.code !== 3) return { ok: false, code: 1, stage: 'inputs', error: `popost video inputs show: ${lastLines(show.stdout || show.stderr, 6)}` };
      const inputs = join(project, 'production', 'inputs');
      const summaryFile = join(inputs, 'summary.md');
      const summary = existsSync(summaryFile) ? readFileSync(summaryFile, 'utf8') : typeof sj.summary === 'string' ? sj.summary : '';
      const totals = existsSync(join(inputs, 'summary.json')) ? (readJson(join(inputs, 'summary.json')) as Json) : {};
      const t = isObj(totals.totals) ? totals.totals : {};
      const sheets = (Array.isArray(totals.sheets) ? totals.sheets : Array.isArray(sj.sheets) ? sj.sheets : []).map((x) => resolve(project, String(x)));
      const credits = typeof t.credits === 'number' ? t.credits : undefined;
      const unpriced = typeof t.unpriced === 'number' ? t.unpriced : 0;
      return {
        ok: false,
        code: 3,
        stage: 'inputs',
        summary,
        sheets,
        credits,
        unpriced,
        next: [
          ...(unpriced ? [`${unpriced} mục chưa có giá ở đây (generator riêng qua POPOST_GEN_CMD): kiểm tra giá với dịch vụ đó trước khi hỏi người dùng.`] : []),
          'Gửi người dùng MỘT tin: tổng chi phí, ảnh tổng hợp đầu vào và bản tóm tắt (summary.md). Chưa sinh gì, chưa tốn phí.',
          'Khi người dùng đồng ý: rk make --agreed "<lời của họ>" --confirm --max-credits <ngân sách đã đồng ý>',
        ],
      };
    }

    // stage 3: make the clips within the agreed budget
    if (o.maxCredits === undefined) return { ok: false, code: 1, stage: 'inputs', error: '--confirm cần --max-credits N (ngân sách người dùng đã đồng ý)' };
    const args = ['video', 'materials', requestsPath, '--out', project, '--template', template, '--confirm', '--max-credits', String(o.maxCredits)];
    if (o.noWait) args.push('--no-wait');
    const mat = await run(args, { env: genv, timeoutMs: 3_600_000 });
    const mj = isObj(mat.json) ? mat.json : {};
    charged = typeof mj.chargedCredits === 'number' ? mj.chargedCredits : undefined;
    const spent = charged === undefined ? {} : { chargedCredits: charged };
    if (mat.code === 4) {
      const pending = Array.isArray(mj.pending) ? mj.pending.map((p) => (isObj(p) ? String(p.file ?? JSON.stringify(p)) : String(p))) : [];
      return { ok: false, code: 4, stage: 'pending', pending, ...spent, next: ['Clip đang được sinh và đã trả tiền khi gửi. Chạy lại đúng lệnh này sau vài phút để lấy về; không tính tiền lần hai.'] };
    }
    if (mat.code === 3) return { ok: false, code: 3, stage: 'inputs', error: 'popost cần xác nhận thêm trước khi sinh', summary: lastLines(mat.stdout, 8), ...spent, next: ['Đọc "confirm" trong kết quả: chưa ghi nhận đồng ý đầu vào (rk make --agreed ...), giá vượt --max-credits, hoặc clip ngoài kế hoạch.'] };
    if (mat.code !== 0) return { ok: false, code: 1, stage: 'failed', error: `popost video materials: ${lastLines(mat.stdout || mat.stderr, 6)}`, ...spent };
  } else if (o.quoteOnly) {
    return { ok: true, code: 0, stage: 'ready', credits: 0, next: ['Không còn clip nào cần sinh: rk make dựng và render, không tốn credits.'] };
  }

  const built = await build(run, genv, o, dir, project, template, fillPath);
  return charged === undefined || built.chargedCredits !== undefined ? built : { ...built, chargedCredits: charged };
};

/**
 * The build of a project whose footage is all there (rk localize: a copy of a finished remake with other words), from
 * the work folder `dir` (its reading and reference), into `project`, rendered to `out`.
 */
export const buildProject = async (run: Runner, env: NodeJS.ProcessEnv, o: { dir: string; project: string; fill: string; out: string; fillArgs?: readonly string[] }): Promise<MakeResult> => {
  const genv: NodeJS.ProcessEnv = { ...env, POPOST_GEN_CMD: env.POPOST_GEN_CMD ?? [...popostCommand(env), 'video', 'generate'].join(' ') };
  const dir = resolve(o.dir);
  return build(run, genv, { dir, out: resolve(o.out), ...(o.fillArgs ? { fillArgs: o.fillArgs } : {}) }, dir, resolve(o.project), join(dir, 'template'), resolve(o.fill));
};

/** The build after the clips: fill, the reference's own music when that is the plan, sound effects, preflight, render. */
const build = async (run: Runner, genv: NodeJS.ProcessEnv, o: MakeOptions, dir: string, project: string, template: string, fillPath: string): Promise<MakeResult> => {

  const fillArgs = o.fillArgs ?? [];
  const filled = await run(['video', 'template', 'fill', template, '--fill', fillPath, '--out', project, ...fillArgs], { env: genv, timeoutMs: 900_000 });
  if (filled.code === 3) return { ok: false, code: 3, stage: 'inputs', error: 'popost video template fill cần đồng ý giá (giọng popost.ai)', summary: lastLines(filled.stdout, 8), next: ['Báo người dùng giá giọng đọc trong kết quả; khi họ đồng ý: chạy lại với --confirm --max-credits N.'] };
  if (filled.code !== 0) return { ok: false, code: 1, stage: 'failed', error: `popost video template fill: ${lastLines(filled.stdout || filled.stderr, 6)}` };
  const fillNow = readJson(fillPath) as Json;
  const reading = join(dir, 'ref');
  if (!fillNow.sound && existsSync(join(reading, 'sound.json'))) {
    const mp = await run(['video', 'music', 'plan', '--project', project, '--reading', reading], { env: genv });
    const proposed = isObj(mp.json) && isObj(mp.json.proposed) ? mp.json.proposed.music : isObj(mp.json) && isObj(mp.json.plan) ? mp.json.plan.music : undefined;
    if (proposed === 'reference') {
      await run(['video', 'music', 'plan', '--project', project, '--music', 'reference'], { env: genv });
      const snd = await run(['video', 'replication', 'sound', project, '--reference', join(dir, 'reference.mp4'), '--out', join(project, 'assets', 'reference.wav')], { env: genv, timeoutMs: 300_000 });
      if (snd.code === 0) {
        fillNow.sound = 'assets/reference.wav';
        writeFileSync(fillPath, JSON.stringify(fillNow, null, 2));
        const again = await run(['video', 'template', 'fill', template, '--fill', fillPath, '--out', project, ...fillArgs], { env: genv, timeoutMs: 900_000 });
        if (again.code !== 0) return { ok: false, code: 1, stage: 'failed', error: `popost video template fill (with the music): ${lastLines(again.stdout || again.stderr, 6)}` };
      }
    }
  }
  await run(['video', 'sfx', 'place', project], { env: genv, timeoutMs: 300_000 });
  const contract = await contractStep(run, genv, project);
  if (contract) return contract;
  const pre = await run(['video', 'preflight', project], { env: genv, timeoutMs: 900_000 });
  const pj = isObj(pre.json) ? pre.json : {};
  if (pj.ok !== true) {
    const problems = (Array.isArray(pj.problems) ? pj.problems.filter(isObj) : []).filter((p) => p.level === 'error').map((p) => `${String(p.at)}: ${String(p.message)}`);
    return { ok: false, code: 1, stage: 'failed', error: 'popost video preflight chưa qua', left: problems.slice(0, 12), next: ['Sửa theo "fix" của popost video preflight project rồi chạy lại rk make.'] };
  }
  const out = resolve(dir, o.out ?? 'remake.mp4');
  const rendered = await run(['video', 'render', project, '--out', out], { env: genv, timeoutMs: 3_600_000 });
  const rj = isObj(rendered.json) ? rendered.json : {};
  if (rendered.code !== 0 || rj.ok !== true) return { ok: false, code: 1, stage: 'failed', error: `popost video render: ${lastLines(rendered.stdout || rendered.stderr, 6)}` };
  return {
    ok: true,
    code: 0,
    stage: 'rendered',
    video: out,
    review: rj.review,
    next: [
      'Chưa giao được ngay: popost yêu cầu xem mọi cảnh và chuyển cảnh của bản render (deliverable: false cho tới khi xem xong).',
      ...(existsSync(join(dir, 'reference.mp4'))
        ? [`popost video compare ${join(dir, 'reference.mp4')} ${out}, rồi popost video look ${out}${existsSync(reading) ? ` --shots-like ${reading}` : ''} --out ${join(dir, 'review')} và mở từng ảnh.`]
        : [`popost video look ${out} --out ${join(dir, 'review')} và mở từng ảnh.`]),
      `Studio để chỉnh tiếp: popost video preview ${project} --edit${existsSync(join(dir, 'reference.mp4')) ? ` --reference ${join(dir, 'reference.mp4')}` : ''}`,
    ],
  };
};
