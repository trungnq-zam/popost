/**
 * `rk batch` (P3-4): many remakes in one go, with one approval and one budget for the whole batch.
 *
 *   rk batch new <batch-dir> [--from <radar-dir|top-*.json|list.txt|folder|video>]... [--format ID --count N] [--limit 10]
 *                [--niche N] [--tier free|budget|premium] [--lib DIR]
 *   rk batch prepare <batch-dir> [--lang vi]      the free steps of every item, as far as each can go without the agent
 *   rk batch status <batch-dir> [--json]
 *   rk batch run <batch-dir> [--agreed "<words>"] [--confirm --budget N] [--every S] [--hours H]
 *
 * Each item is a work folder (items/<id>) that goes through the same steps as one remake: rk analyze, the reading the
 * agent completes, rk plan (or the template of a format, without reading again), fill.json and requests.json the agent
 * writes, and rk make. `prepare` runs every free step and stops each item where it needs the agent or the price; the
 * priced items make ONE message (summary.md: every item's inputs and credits, and the total). The user's yes and a
 * budget let `run` make them unattended: first the clips of earlier runs still being made are picked up (paid when
 * they were sent: never sent again), then the items are started in order while what they were approved for fits in
 * what is left of the budget (the balance too, when an account is connected), and the clips being made are looked at
 * again every S seconds for up to H hours. Everything is kept in batch.json, written before and after each step, so a
 * run cut off (a closed laptop, a lost connection) goes on where it stopped; an item cut off while it was spending
 * counts for all it was approved for (what that run spent is never reported), so the cap holds even then.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { analyze } from './analyze';
import { bundleSource } from './card';
import { findFormat, readLibrary } from './format';
import { make, type MakeResult } from './make';
import { plan, type Tier } from './plan';
import type { Runner } from './popost';
import { readRadar, top } from './radar';
import { todoReport } from './todo';

export type ItemStage = 'reading' | 'fill' | 'requests' | 'priced' | 'ready' | 'running' | 'pending' | 'rendered' | 'failed' | 'over-budget' | 'changed';

export type ItemSource =
  | { readonly kind: 'video'; readonly video: string; readonly url?: string; readonly title?: string; readonly niche?: string; readonly score?: number }
  | { readonly kind: 'format'; readonly format: string };

export interface BatchItem {
  readonly id: string;
  readonly source: ItemSource;
  /** the work folder, relative to the batch folder */
  readonly dir: string;
  readonly tier: Tier;
  stage: ItemStage;
  /** what to do next, or why it stopped */
  note?: string;
  left?: string[];
  /** credits of the clips still to make, from popost video inputs show (0: nothing to pay) */
  credits?: number;
  unpriced?: number;
  clips?: number;
  /** what the user was shown for this item (production/inputs/summary.*, requests.json) */
  shown?: string;
  sheets?: string[];
  /** what the user agreed to for this item */
  approved?: { readonly credits: number; readonly shown?: string; readonly at: string };
  /** credits popost reported spent for this item, all runs added up */
  charged?: number;
  /** credits held while the item is being made and not reported yet */
  reserved?: number;
  /**
   * a run was cut off while it was spending, so what that run spent was never reported: the item counts for all it was
   * approved for (or what was reported, when more), never less than it may have cost
   */
  uncertain?: boolean;
  video?: string;
  history: { readonly at: string; readonly stage: ItemStage; readonly credits?: number; readonly note?: string }[];
}

export interface Approval {
  readonly words: string;
  readonly at: string;
  readonly items: readonly string[];
  readonly total: number;
}

export interface Batch {
  readonly version: 1;
  readonly name: string;
  readonly created: string;
  tier: Tier;
  /** the format library the format items come from */
  lib?: string;
  items: BatchItem[];
  approvals: Approval[];
  /** the budget of the last confirmed run */
  budget?: number;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): unknown => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as unknown) : undefined);
const round = (n: number): number => Math.round(n * 100) / 100;

export const batchFile = (dir: string): string => join(dir, 'batch.json');

export const readBatch = (dir: string): Batch | undefined => {
  const j = readJson(batchFile(dir));
  return isObj(j) ? (j as unknown as Batch) : undefined;
};

export const writeBatch = (dir: string, b: Batch): void => {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `batch.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(b, null, 2));
  renameSync(tmp, batchFile(dir));
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * One command at a time on a batch: two runs at once would both send what one of them is already making. The lock is
 * the pid of the command holding it (batch.lock); a lock whose process is gone (a closed laptop, a killed run) is taken over.
 */
export const takeLock = (dir: string): { ok: true; release: () => void } | { ok: false; pid: number } => {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'batch.lock');
  try {
    writeFileSync(f, String(process.pid), { flag: 'wx' });
  } catch {
    const pid = Number(readFileSync(f, 'utf8').trim());
    if (pid && pid !== process.pid && alive(pid)) return { ok: false, pid };
    writeFileSync(f, String(process.pid));
  }
  return {
    ok: true,
    release: () => {
      try {
        if (readFileSync(f, 'utf8').trim() === String(process.pid)) unlinkSync(f);
      } catch {
        // already gone
      }
    },
  };
};

const busy = (pid: number): string => `lô đang được một lệnh khác chạy (pid ${pid}); chờ nó xong, hoặc dừng nó rồi chạy lại`;

const slug = (s: string): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'video';

const VIDEO = /\.(mp4|mov|m4v|webm|mkv)$/i;

// ---------------------------------------------------------------- what goes in

export interface Collected {
  readonly sources: ItemSource[];
  /** what could not go in, and why */
  readonly skipped: string[];
}

/**
 * The references a source names: the top videos of a radar (a radar folder or a top-*.json it wrote) that have a copy
 * on this machine, the video files and PostBundles of a folder, the lines of a list (.txt: paths; a link needs the
 * video first), a PostBundle, or a video file.
 */
export const collect = (from: string, o: { niche?: string; limit?: number; now?: Date } = {}): Collected => {
  const p = resolve(from);
  const skipped: string[] = [];
  const sources: ItemSource[] = [];
  const needsFile = (what: string) => skipped.push(`${what}: chưa có file video trên máy (popost link parse --confirm, hoặc tải về rồi thêm file)`);
  const fromRanked = (ranked: { item: { url?: string; title?: string; niche: string; video?: string }; score?: number }[]) => {
    for (const r of ranked) {
      const v = r.item.video;
      if (v && existsSync(v)) sources.push({ kind: 'video', video: resolve(v), ...(r.item.url ? { url: r.item.url } : {}), ...(r.item.title ? { title: r.item.title } : {}), niche: r.item.niche, ...(r.score !== undefined ? { score: r.score } : {}) });
      else needsFile(r.item.title?.slice(0, 60) || r.item.url || 'video');
    }
  };
  if (!existsSync(p)) return { sources, skipped: [`không có ${p}`] };
  if (statSync(p).isDirectory()) {
    if (existsSync(join(p, 'radar.json'))) {
      const t = top(readRadar(p), { niche: o.niche, limit: 50, now: o.now });
      fromRanked(t.niches.flatMap((n) => n.ranked).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.views - a.views));
    } else {
      const files = readdirSync(p, { recursive: true }).map(String).sort();
      for (const f of files) {
        const full = join(p, f);
        if (basename(f) === 'postbundle.json') {
          const { source, video } = bundleSource(full);
          if (video && existsSync(video)) sources.push({ kind: 'video', video, ...(source.url ? { url: source.url } : {}), ...(source.title ? { title: source.title } : {}) });
          else needsFile(source.url ?? full);
        } else if (VIDEO.test(f) && !f.split(/[\\/]/).some((part) => part === 'items' || part.startsWith('.'))) sources.push({ kind: 'video', video: full });
      }
      if (!files.length) skipped.push(`${p}: thư mục trống`);
    }
  } else if (p.endsWith('.json')) {
    const j = readJson(p);
    if (isObj(j) && Array.isArray(j.niches)) {
      const ranked = (j.niches as { ranked?: unknown[] }[]).flatMap((n) => (Array.isArray(n.ranked) ? n.ranked : [])).filter(isObj) as unknown as { item: { url?: string; title?: string; niche: string; video?: string }; score?: number; views: number }[];
      fromRanked(ranked.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.views - a.views));
    } else {
      const { source, video } = bundleSource(p);
      if (video && existsSync(video)) sources.push({ kind: 'video', video, ...(source.url ? { url: source.url } : {}), ...(source.title ? { title: source.title } : {}) });
      else needsFile(source.url ?? p);
    }
  } else if (p.endsWith('.txt')) {
    for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      if (/^https?:\/\//i.test(t)) needsFile(t);
      else if (existsSync(resolve(t)) && VIDEO.test(t)) sources.push({ kind: 'video', video: resolve(t) });
      else skipped.push(`${t}: không phải file video`);
    }
  } else if (VIDEO.test(p)) sources.push({ kind: 'video', video: p });
  else skipped.push(`${p}: không đọc được (radar, top-*.json, danh sách .txt, thư mục, postbundle hay file video)`);
  return { sources: o.limit === undefined ? sources : sources.slice(0, o.limit), skipped };
};

export interface NewOptions {
  readonly from?: readonly string[];
  readonly format?: string;
  readonly count?: number;
  readonly limit?: number;
  readonly niche?: string;
  readonly tier?: Tier;
  readonly lib?: string;
  readonly now?: Date;
}

export interface NewResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly added: readonly string[];
  readonly skipped: readonly string[];
  readonly total: number;
}

/** Starts a batch, or adds to one: each reference (or each remake of a format) becomes an item with its own folder. */
export const newBatch = (dir: string, o: NewOptions): NewResult => {
  const lock = takeLock(resolve(dir));
  if (!lock.ok) return { ok: false, code: 1, error: busy(lock.pid), added: [], skipped: [], total: 0 };
  try {
    return addItems(dir, o);
  } finally {
    lock.release();
  }
};

const addItems = (dir: string, o: NewOptions): NewResult => {
  const at = resolve(dir);
  const now = (o.now ?? new Date()).toISOString();
  const b: Batch = readBatch(at) ?? { version: 1, name: basename(at), created: now, tier: o.tier ?? 'budget', items: [], approvals: [] };
  const skipped: string[] = [];
  const sources: ItemSource[] = [];
  for (const f of o.from ?? []) {
    const c = collect(f, { niche: o.niche, now: o.now });
    sources.push(...c.sources);
    skipped.push(...c.skipped);
  }
  if (o.format) {
    if (!o.lib) return { ok: false, code: 2, error: 'cần thư viện định dạng', added: [], skipped, total: b.items.length };
    const { group } = findFormat(readLibrary(o.lib), o.format);
    if (!group) return { ok: false, code: 1, error: `không có định dạng '${o.format}' trong ${o.lib} (rk format list)`, added: [], skipped, total: b.items.length };
    b.lib = o.lib;
    for (let i = 0; i < (o.count ?? 1); i++) sources.push({ kind: 'format', format: o.format });
  }
  if (!sources.length && !skipped.length) return { ok: false, code: 2, error: 'không có gì để thêm: --from <nguồn> hoặc --format <id> --count N', added: [], skipped, total: b.items.length };
  const have = new Set(b.items.map((i) => (i.source.kind === 'video' ? i.source.video : '')));
  const fresh = sources.filter((s) => s.kind === 'format' || !have.has(s.video));
  for (const s of sources) if (s.kind === 'video' && have.has(s.video)) skipped.push(`${s.video}: đã có trong lô`);
  const room = o.limit === undefined ? fresh : fresh.slice(0, Math.max(0, o.limit));
  const added: string[] = [];
  for (const s of room) {
    const n = String(b.items.length + 1).padStart(2, '0');
    const id = `${n}-${s.kind === 'video' ? slug(s.title || basename(s.video, extname(s.video))) : slug(s.format)}`;
    b.items.push({ id, source: s, dir: join('items', id), tier: o.tier ?? b.tier, stage: 'reading', history: [] });
    added.push(id);
  }
  writeBatch(at, b);
  return { ok: true, code: 0, added, skipped, total: b.items.length };
};

// ---------------------------------------------------------------- the free steps

/** A fingerprint of what the user is shown for an item: popost's inputs summary and the request list. */
export const shownOf = (work: string): string | undefined => {
  const files = [join(work, 'project', 'production', 'inputs', 'summary.json'), join(work, 'project', 'production', 'inputs', 'summary.md'), join(work, 'requests.json')].filter(existsSync);
  if (!files.length) return undefined;
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(f));
  return h.digest('hex').slice(0, 16);
};

const log = (item: BatchItem, stage: ItemStage, now: string, extra: { credits?: number; note?: string } = {}): void => {
  item.stage = stage;
  item.history.push({ at: now, stage, ...(extra.credits !== undefined ? { credits: extra.credits } : {}), ...(extra.note ? { note: extra.note.slice(0, 200) } : {}) });
};

const clear = (item: BatchItem): void => {
  delete item.note;
  delete item.left;
};

/** Stages prepare leaves alone: started, or done. */
const STARTED: readonly ItemStage[] = ['running', 'pending', 'rendered'];

/** One item through every free step it can take; it stops where the agent has to write something, or at its price. */
export const advance = async (run: Runner, env: NodeJS.ProcessEnv, batchDir: string, b: Batch, item: BatchItem, o: { lang?: string; now: () => Date }): Promise<void> => {
  if (STARTED.includes(item.stage)) return;
  const work = join(batchDir, item.dir);
  const stamp = () => o.now().toISOString();
  clear(item);
  if (!existsSync(join(work, 'plan.json'))) {
    if (item.source.kind === 'video') {
      if (!existsSync(join(work, 'ref', 'measure.json'))) {
        const r = await analyze(run, env, { input: item.source.video, dir: work });
        if (!r.ok) {
          item.note = `rk analyze: ${r.error ?? 'không đọc được video'}`;
          log(item, 'failed', stamp(), { note: item.note });
          return;
        }
      }
      const todo = todoReport(join(work, 'ref'));
      if (!todo.ok) {
        item.note = `hoàn tất bản đọc ${item.dir}/ref/elements.json (rk todo ${item.dir}), rồi chạy lại rk batch prepare`;
        item.left = todo.left.slice(0, 8);
        if (item.stage !== 'reading') log(item, 'reading', stamp());
        return;
      }
      const p = await plan(run, env, { dir: work, tier: item.tier });
      if (!p.ok) {
        item.note = `rk plan: ${p.error ?? 'chưa lập được kế hoạch'}`;
        item.left = (p.left ?? []).slice(0, 8);
        log(item, 'reading', stamp(), { note: item.note });
        return;
      }
    } else {
      const lib = b.lib;
      const found = lib ? findFormat(readLibrary(lib), item.source.format) : {};
      if (!lib || !found.group || !found.sample) {
        item.note = `không còn định dạng '${item.source.format}' trong thư viện${lib ? ` ${lib}` : ''}`;
        log(item, 'failed', stamp(), { note: item.note });
        return;
      }
      const src = join(lib, found.sample.template);
      if (!existsSync(join(work, 'template', 'template.json'))) {
        mkdirSync(work, { recursive: true });
        cpSync(src, join(work, 'template'), { recursive: true });
      }
      const g = found.group;
      const p = await plan(run, env, { dir: work, tier: item.tier, template: 'template', format: { id: g.id, sample: found.sample.id, key: g.key, ...(g.name !== g.key ? { name: g.name } : {}) } });
      if (!p.ok) {
        item.note = `rk plan --format: ${p.error ?? 'chưa lập được kế hoạch'}`;
        log(item, 'failed', stamp(), { note: item.note });
        return;
      }
    }
  }
  const pj = readJson(join(work, 'plan.json'));
  item.clips = isObj(pj) && Array.isArray(pj.clipFiles) ? pj.clipFiles.length : 0;
  const m = await make(run, env, { dir: work, quoteOnly: true, ...(o.lang ? { lang: o.lang } : {}) });
  const reason = m.error ?? m.next?.[0];
  if (m.stage === 'ready') {
    item.credits = 0;
    item.shown = shownOf(work);
    if (item.stage !== 'ready') log(item, 'ready', stamp(), { credits: 0 });
    return;
  }
  if (m.stage === 'inputs' && m.code === 3 && !m.error) {
    item.credits = m.credits ?? 0;
    item.unpriced = m.unpriced ?? 0;
    item.sheets = (m.sheets ?? []).map((s) => relative(batchDir, s));
    item.shown = shownOf(work);
    if (item.unpriced) item.note = `${item.unpriced} clip chưa có giá (generator riêng báo giá sau khi đầu vào được xác nhận): duyệt với --per-video N`;
    log(item, 'priced', stamp(), { credits: item.credits });
    return;
  }
  const stage: ItemStage = m.stage === 'requests' ? 'requests' : m.stage === 'blocked' ? 'fill' : 'failed';
  item.note = reason ? `${reason}` : 'xem rk make trong thư mục này';
  item.left = (m.left ?? []).slice(0, 8);
  if (item.stage !== stage || stage === 'failed') log(item, stage, stamp(), { note: item.note });
};

export interface PrepareResult {
  readonly batch: Batch;
  /** items waiting for the agent: their reading, the fill or the requests */
  readonly agent: number;
  readonly priced: number;
  readonly total: number;
  /** waiting items with clips popost cannot price (a generator of the user's own) */
  readonly unpriced: number;
  readonly summary: string;
  readonly page: string;
}

export const prepare = async (run: Runner, env: NodeJS.ProcessEnv, dir: string, o: { lang?: string; now?: () => Date } = {}): Promise<PrepareResult | { error: string }> => {
  const at = resolve(dir);
  const b = readBatch(at);
  if (!b) return { error: `không có ${batchFile(at)}: rk batch new trước` };
  const lock = takeLock(at);
  if (!lock.ok) return { error: busy(lock.pid) };
  try {
    return await prepareLocked(run, env, at, b, o);
  } finally {
    lock.release();
  }
};

const prepareLocked = async (run: Runner, env: NodeJS.ProcessEnv, at: string, b: Batch, o: { lang?: string; now?: () => Date }): Promise<PrepareResult> => {
  const now = o.now ?? (() => new Date());
  for (const item of b.items) {
    await advance(run, env, at, b, item, { lang: o.lang, now });
    writeBatch(at, b);
  }
  const balance = await balanceOf(run, env);
  const summary = writeSummary(at, b, balance, !!env.POPOST_GEN_CMD);
  const page = writePage(at, b);
  const waiting = b.items.filter((i) => (i.stage === 'priced' || i.stage === 'ready') && !covered(i));
  return { batch: b, agent: b.items.filter((i) => ['reading', 'fill', 'requests'].includes(i.stage)).length, priced: waiting.length, total: round(waiting.reduce((n, i) => n + (i.credits ?? 0), 0)), unpriced: waiting.filter((i) => i.unpriced).length, summary, page };
};

/**
 * The popost.ai balance, when the clips are paid from it: with a generator of the user's own (POPOST_GEN_CMD) they are
 * paid at that service, in its own unit, and the balance does not limit the batch (null).
 */
export const balanceOf = async (run: Runner, env: NodeJS.ProcessEnv): Promise<number | null> => {
  if (env.POPOST_GEN_CMD) return null;
  const r = await run(['account'], { env }).catch(() => undefined);
  const c = r && isObj(r.json) && isObj(r.json.credits) ? r.json.credits : undefined;
  return c && typeof c.balance === 'number' ? c.balance : null;
};

/** The approval still covers the item: it was shown exactly this (and, priced, at this price or less). */
export const covered = (i: BatchItem): boolean => !!i.approved && i.approved.shown === i.shown && (i.credits ?? 0) <= i.approved.credits + 1e-9;

const toApprove = (b: Batch): BatchItem[] => b.items.filter((i) => (i.stage === 'priced' || i.stage === 'ready') && !covered(i));

/** summary.md: the one message for the user, every item to approve with what it sends to the models and its credits. */
export const summaryText = (batchDir: string, b: Batch, balance: number | null, own = false): string => {
  const items = toApprove(b);
  const total = round(items.reduce((n, i) => n + (i.credits ?? 0), 0));
  const rows = items.map((i) => `| ${i.id} | ${i.tier} | ${i.clips ?? 0} | ${i.credits ?? 0}${i.unpriced ? ` (+${i.unpriced} clip chưa có giá)` : ''} |`);
  const unpriced = items.filter((i) => i.unpriced).length;
  const agent = b.items.filter((i) => ['reading', 'fill', 'requests', 'failed', 'changed', 'over-budget'].includes(i.stage) && !(i.stage === 'over-budget' && covered(i)));
  const parts = [
    `# Lô ${b.name}: ${items.length} video chờ duyệt, ${total} credits`,
    '',
    own
      ? 'Clip do generator riêng sinh (POPOST_GEN_CMD): trả ở dịch vụ đó, theo đơn vị của nó; số dư popost.ai không dùng cho clip.'
      : balance === null ? 'Số dư: chưa kết nối tài khoản popost.ai.' : `Số dư: ${balance} credits${balance < total ? ` (thiếu ${round(total - balance)} cho cả lô: lô dừng khi hết)` : ''}.`,
    '',
    ...(items.length ? ['| Video | Mức | Clip | Credits |', '| --- | --- | --- | --- |', ...rows, `| Tổng | | ${items.reduce((n, i) => n + (i.clips ?? 0), 0)} | ${total} |`, ''] : ['Chưa có video nào sẵn sàng để duyệt.', '']),
    ...(agent.length ? ['Chưa vào lần duyệt này:', '', ...agent.map((i) => `- ${i.id} (${STAGE_TEXT[i.stage]}): ${i.note ?? ''}`), ''] : []),
    ...(unpriced ? [`${unpriced} video có clip chưa có giá: generator riêng (POPOST_GEN_CMD) chỉ báo giá sau khi đầu vào được xác nhận. Hỏi người dùng mức tối đa mỗi video (--per-video N); popost giữ từng video trong mức đó, lô giữ tổng trong --budget.`, ''] : []),
    ...(items.length ? [`Duyệt cả lô: rk batch run ${batchDir} --agreed "<lời người dùng>" --confirm --budget ${unpriced ? '<trần>' : total}${unpriced ? ' --per-video <mức mỗi video>' : ''}`, ''] : []),
  ];
  for (const i of items) {
    const md = join(batchDir, i.dir, 'project', 'production', 'inputs', 'summary.md');
    parts.push(`## ${i.id}`, '', `Nguồn: ${i.source.kind === 'video' ? `${i.source.title ?? basename(i.source.video)}${i.source.url ? ` (${i.source.url})` : ''}` : `định dạng ${i.source.format}`}. ${i.credits ? `${i.credits} credits.` : 'Không tốn credits.'}`, '');
    if (existsSync(md)) parts.push(readFileSync(md, 'utf8').trim(), '');
    for (const s of i.sheets ?? []) parts.push(`Ảnh đầu vào: ${s}`);
    if (i.sheets?.length) parts.push('');
  }
  return parts.join('\n');
};

export const writeSummary = (batchDir: string, b: Batch, balance: number | null, own = false): string => {
  const f = join(batchDir, 'summary.md');
  writeFileSync(f, summaryText(batchDir, b, balance, own));
  return f;
};

// ---------------------------------------------------------------- the run

/** Credits spent or held by the batch: reported spend, holds of items being made, and in full what a cut-off run may have spent. */
export const spentOf = (b: Batch): number =>
  round(b.items.reduce((n, i) => n + (i.uncertain ? Math.max(i.charged ?? 0, i.approved?.credits ?? 0) : (i.charged ?? 0) + (i.reserved ?? 0)), 0));

export interface RunOptions {
  readonly agreed?: string;
  readonly confirm?: boolean;
  readonly budget?: number;
  /**
   * for an item popost cannot price (a generator of the user's own, POPOST_GEN_CMD, is priced only once its inputs are
   * confirmed): the most the user agreed to spend on it; popost holds each such item to it, the batch cap holds the sum
   */
  readonly perVideo?: number;
  /** seconds between two looks at the clips being made */
  readonly every?: number;
  /** hours the run waits for clips being made before it stops (they are picked up by the next run) */
  readonly hours?: number;
  readonly lang?: string;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface RunResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly batch?: Batch;
  /** what a run would start, in order, and whether it fits (without --confirm) */
  readonly plan?: readonly { readonly id: string; readonly credits: number; readonly fits: boolean }[];
  readonly started: readonly string[];
  readonly rendered: readonly string[];
  readonly pending: readonly string[];
  readonly failed: readonly string[];
  readonly overBudget: readonly string[];
  readonly unapproved: readonly string[];
  readonly spent: number;
  readonly budget?: number;
  readonly balance?: number | null;
  readonly page?: string;
  readonly next?: readonly string[];
}

const empty = { started: [], rendered: [], pending: [], failed: [], overBudget: [], unapproved: [] };

/** What one rk make answered, written into the item: its spend, its stage, its hold. */
export const apply = (item: BatchItem, r: MakeResult, now: string): void => {
  const spent = r.chargedCredits ?? 0;
  item.charged = round((item.charged ?? 0) + spent);
  const left = Math.max(0, round((item.approved?.credits ?? 0) - item.charged));
  clear(item);
  if (r.code === 0 && r.stage === 'rendered') {
    item.video = r.video;
    item.reserved = 0;
    log(item, 'rendered', now, { credits: spent });
  } else if (r.code === 4) {
    item.reserved = left;
    item.note = `${(r.pending ?? []).length} clip đang được sinh (đã trả khi gửi)`;
    log(item, 'pending', now, { credits: spent, note: item.note });
  } else {
    item.reserved = 0;
    item.note = r.error ?? r.next?.[0] ?? `rk make dừng ở ${r.stage}`;
    item.left = (r.left ?? []).slice(0, 8);
    log(item, r.code === 3 ? 'changed' : 'failed', now, { credits: spent, note: item.note });
  }
};

export const runBatch = async (run: Runner, env: NodeJS.ProcessEnv, dir: string, o: RunOptions): Promise<RunResult> => {
  const at = resolve(dir);
  const b = readBatch(at);
  if (!b) return { ok: false, code: 1, error: `không có ${batchFile(at)}: rk batch new trước`, spent: 0, ...empty };
  const lock = takeLock(at);
  if (!lock.ok) return { ok: false, code: 1, error: busy(lock.pid), spent: spentOf(b), ...empty };
  try {
    return await runLocked(run, env, dir, at, b, o);
  } finally {
    lock.release();
  }
};

const runLocked = async (run: Runner, env: NodeJS.ProcessEnv, dir: string, at: string, b: Batch, o: RunOptions): Promise<RunResult> => {
  const now = o.now ?? (() => new Date());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const stamp = () => now().toISOString();
  const save = () => writeBatch(at, b);

  // the user's yes covers exactly the items summary.md showed as waiting, at their price
  if (o.agreed !== undefined) {
    const words = o.agreed.trim();
    if (!words) return { ok: false, code: 2, error: '--agreed cần đúng lời người dùng đồng ý', spent: spentOf(b), ...empty };
    const waiting = toApprove(b);
    if (!waiting.length) return { ok: false, code: 1, error: 'không có video nào chờ duyệt: rk batch prepare trước', spent: spentOf(b), ...empty };
    const items = waiting.filter((i) => !i.unpriced || o.perVideo !== undefined);
    if (!items.length) return { ok: false, code: 2, error: `${waiting.length} video chưa có giá (generator riêng): --per-video N, mức tối đa mỗi video người dùng đồng ý`, spent: spentOf(b), ...empty };
    const on = stamp();
    const worth = (i: BatchItem) => round((i.credits ?? 0) + (i.unpriced ? (o.perVideo as number) : 0));
    for (const i of items) {
      i.approved = { credits: worth(i), ...(i.shown ? { shown: i.shown } : {}), at: on };
      clear(i);
    }
    b.approvals.push({ words, at: on, items: items.map((i) => i.id), total: round(items.reduce((n, i) => n + worth(i), 0)) });
    save();
  }
  const words = b.approvals.at(-1)?.words;
  const queue = b.items.filter((i) => ['priced', 'ready', 'over-budget'].includes(i.stage) && covered(i));
  const unapproved = b.items.filter((i) => (i.stage === 'priced' || i.stage === 'ready') && !covered(i)).map((i) => i.id);

  if (!o.confirm) {
    let left = o.budget === undefined ? Infinity : o.budget - spentOf(b);
    const planned = queue.map((i) => {
      const need = i.approved?.credits ?? 0;
      const fits = need <= left + 1e-9;
      if (fits) left -= need;
      else left = -Infinity;
      return { id: i.id, credits: need, fits };
    });
    return {
      ok: true,
      code: unapproved.length && !queue.length ? 3 : 0,
      batch: b,
      plan: planned,
      spent: spentOf(b),
      ...(o.budget !== undefined ? { budget: o.budget } : {}),
      ...empty,
      unapproved,
      next: [
        ...(unapproved.length ? [`${unapproved.length} video chờ duyệt: gửi người dùng summary.md (một tin), rồi rk batch run ${dir} --agreed "<lời họ>" --confirm --budget N`] : []),
        ...(queue.length ? [`Chạy: rk batch run ${dir} --confirm --budget N (không gửi gì khi chưa có --confirm)`] : []),
      ],
    };
  }
  if (o.budget === undefined || !Number.isFinite(o.budget) || o.budget < 0) return { ok: false, code: 2, error: '--confirm cần --budget N: trần credits cho cả lô, người dùng đã đồng ý', spent: spentOf(b), ...empty, unapproved };
  const budget = o.budget;
  b.budget = budget;
  const balance = await balanceOf(run, env);
  const spentAtStart = spentOf(b);
  // the cap: the budget, and what the balance can still pay for
  const cap = balance === null ? budget : Math.min(budget, spentAtStart + balance);
  const work = (i: BatchItem) => join(at, i.dir);
  const started: string[] = [];
  const overBudget: string[] = [];

  // 1. clips of earlier runs: picked up first (paid when sent, never sent again). A run cut off while an item was
  //    running may have stopped anywhere, before popost recorded the yes or after it paid: the item counts for all it
  //    was approved for, and goes on with the same yes while what it was shown has not changed
  for (const i of b.items.filter((x) => x.stage === 'running' || x.stage === 'pending')) {
    const cut = i.stage === 'running';
    if (cut) {
      i.uncertain = true;
      if (i.shown !== shownOf(work(i))) {
        i.reserved = 0;
        i.note = 'đầu vào đổi sau khi duyệt: rk batch prepare, rồi hỏi lại người dùng';
        log(i, 'changed', stamp(), { note: i.note });
        save();
        continue;
      }
    }
    const left = Math.max(0, round((i.approved?.credits ?? 0) - (i.charged ?? 0)));
    const r = await make(run, env, { dir: work(i), confirm: true, maxCredits: left, noWait: true, ...(cut && words && (i.approved?.credits ?? 0) > 0 ? { agreed: words } : {}), ...(o.lang ? { lang: o.lang } : {}) });
    apply(i, r, stamp());
    save();
  }

  // 2. new items, in order, while what each was approved for fits in what is left
  for (const i of queue) {
    if (i.shown !== shownOf(work(i))) {
      i.note = 'đầu vào đổi sau khi duyệt: rk batch prepare, rồi hỏi lại người dùng';
      log(i, 'changed', stamp(), { note: i.note });
      save();
      continue;
    }
    const need = i.approved?.credits ?? 0;
    const left = round(cap - spentOf(b));
    if (need > left + 1e-9) {
      i.note = `cần ${need} credits, trần còn ${Math.max(0, left)}`;
      log(i, 'over-budget', stamp(), { note: i.note });
      overBudget.push(i.id);
      save();
      // the cap is reached: nothing after it starts (the order is the order the user approved)
      for (const rest of queue.slice(queue.indexOf(i) + 1)) {
        if (rest.stage === 'over-budget' || !covered(rest)) continue;
        rest.note = 'trần ngân sách đã chạm';
        log(rest, 'over-budget', stamp(), { note: rest.note });
        overBudget.push(rest.id);
      }
      save();
      break;
    }
    i.reserved = need;
    clear(i);
    log(i, 'running', stamp());
    save();
    started.push(i.id);
    const r = await make(run, env, { dir: work(i), confirm: true, maxCredits: need, noWait: true, ...(words && need > 0 ? { agreed: words } : {}), ...(o.lang ? { lang: o.lang } : {}) });
    apply(i, r, stamp());
    save();
  }

  // 3. the clips being made, looked at again until they are all there or the time is up
  const deadline = now().getTime() + (o.hours ?? 10) * 3_600_000;
  while (b.items.some((i) => i.stage === 'pending') && now().getTime() < deadline) {
    await sleep((o.every ?? 120) * 1000);
    for (const i of b.items.filter((x) => x.stage === 'pending')) {
      const r = await make(run, env, { dir: work(i), confirm: true, maxCredits: Math.max(0, round((i.approved?.credits ?? 0) - (i.charged ?? 0))), noWait: true, ...(o.lang ? { lang: o.lang } : {}) });
      apply(i, r, stamp());
      save();
    }
  }

  const page = writePage(at, b);
  writeSummary(at, b, balance === null ? null : Math.max(0, round(balance - (spentOf(b) - spentAtStart))), !!env.POPOST_GEN_CMD);
  const ids = (s: ItemStage) => b.items.filter((i) => i.stage === s).map((i) => i.id);
  const pending = ids('pending');
  const failed = [...ids('failed'), ...ids('changed')];
  const rendered = ids('rendered');
  return {
    ok: !pending.length && !failed.length && !overBudget.length,
    code: pending.length ? 4 : failed.length || overBudget.length ? 1 : 0,
    batch: b,
    started,
    rendered,
    pending,
    failed,
    overBudget,
    unapproved,
    spent: spentOf(b),
    budget,
    balance,
    page,
    next: [
      ...(pending.length ? [`${pending.length} video còn clip đang sinh: chạy lại rk batch run ${dir} --confirm --budget ${budget} để lấy về (không trả tiền lần hai)`] : []),
      ...(failed.length ? [`${failed.length} video dừng: xem ghi chú trong rk batch status ${dir}, sửa rồi rk batch prepare`] : []),
      ...(overBudget.length ? [`${overBudget.length} video không vừa trần: nâng --budget (người dùng đồng ý) hoặc để lô sau`] : []),
      ...(rendered.length ? ['Video đã render chưa giao được ngay: xem từng cảnh như rk make hướng dẫn (popost video look), rồi rk export'] : []),
    ],
  };
};

// ---------------------------------------------------------------- the page

/** The price of an item as people read it: credits, clips popost cannot price, what was approved. */
export const priceText = (i: BatchItem): string => {
  const parts = [`${i.credits ?? 0} credits`];
  if (i.unpriced) parts.push(`${i.unpriced} clip chưa có giá`);
  const text = parts.join(' + ');
  return i.approved && i.approved.credits !== (i.credits ?? 0) ? `${text} (duyệt tối đa ${i.approved.credits})` : text;
};

/** What state an item is in, with its approval. */
export const stateText = (i: BatchItem): string =>
  i.approved && (i.stage === 'priced' || i.stage === 'ready') ? (covered(i) ? 'đã duyệt, chờ chạy' : 'đổi sau khi duyệt, cần duyệt lại') : STAGE_TEXT[i.stage];

export const STAGE_TEXT: Record<ItemStage, string> = {
  reading: 'chờ hoàn tất bản đọc',
  fill: 'chờ fill.json, scene',
  requests: 'chờ prompt clip',
  priced: 'chờ duyệt',
  ready: 'sẵn sàng, 0 credits',
  running: 'đang chạy',
  pending: 'clip đang sinh',
  rendered: 'đã render',
  failed: 'dừng',
  'over-budget': 'vượt trần',
  changed: 'đổi sau khi duyệt',
};

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

export const batchHtml = (batchDir: string, b: Batch): string => {
  const spent = spentOf(b);
  const count = (s: ItemStage) => b.items.filter((i) => i.stage === s).length;
  const rows = b.items.map((i) => {
    const name = i.source.kind === 'video' ? i.source.title?.slice(0, 80) || basename(i.source.video) : `định dạng ${i.source.format}`;
    const video = i.video ? relative(batchDir, i.video) : undefined;
    return `<tr><td>${esc(i.id)}<br><span class="sub">${esc(name)}</span></td><td>${esc(stateText(i))}${i.note ? `<br><span class="sub">${esc(i.note)}</span>` : ''}</td><td class="n">${i.clips ?? '—'}</td><td class="n">${i.credits === undefined ? '—' : esc(i.unpriced || i.approved ? priceText(i).replace(' credits', '') : String(i.credits))}</td><td class="n">${i.charged !== undefined ? i.charged : '—'}${i.uncertain ? '*' : ''}</td><td>${video ? `<a href="${esc(video)}">remake</a>` : ''}</td></tr>`;
  });
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lô ${esc(b.name)}</title>
<style>
:root{--page:#f9f9f9;--surface:#fff;--ink:#191919;--ink-2:#666;--line:#e7e7e7;--border:rgba(11,11,11,.1);--link:#257de0;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink-2:#9c9c9c;--line:#303030;--border:rgba(255,255,255,.1);--link:#338ced;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px 40px}h1{font-size:24px;margin:0 0 4px;overflow-wrap:anywhere}.sub{color:var(--ink-2)}
.box{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px 16px;overflow-x:auto;margin-top:16px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid var(--line)}th{color:var(--ink-2);font-weight:500}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}a{color:var(--link)}footer{color:var(--ink-2);font-size:13px;margin-top:16px}
</style></head><body><main>
<h1>Lô ${esc(b.name)}</h1>
<p class="sub">${b.items.length} video · ${count('rendered')} đã render · ${count('pending')} clip đang sinh · đã tiêu ${spent}${b.budget !== undefined ? ` / trần ${b.budget}` : ''} credits</p>
<div class="box"><table>
<thead><tr><th>Video</th><th>Trạng thái</th><th class="n">Clip</th><th class="n">Giá</th><th class="n">Đã tiêu</th><th></th></tr></thead>
<tbody>${rows.join('\n')}</tbody></table></div>
<footer>Giá: credits của clip còn phải sinh, theo popost video inputs show; clip của generator riêng chỉ có giá khi sinh, trong mức người dùng duyệt cho mỗi video. Đã tiêu: credits popost báo cho video đó, cộng mọi lần chạy.${b.items.some((i) => i.uncertain) ? ' *: một lần chạy bị ngắt khi đang sinh nên popost chưa báo số đã tiêu: tính đủ phần đã duyệt (số thật xem ở popost.ai).' : ''}</footer>
</main></body></html>
`;
};

export const writePage = (batchDir: string, b: Batch): string => {
  const f = join(batchDir, 'batch.html');
  writeFileSync(f, batchHtml(batchDir, b));
  return f;
};
