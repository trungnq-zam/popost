/**
 * `rk quote <template dir>` (P0-6): right after the reference is read, what the remake would cost at three tiers, from the
 * live model list (`popost video generate --models`). Read-only: nothing is generated or charged. The prices come from
 * popost each time; none is written into rk.
 *
 * - free: no generated clip; filmed shots are re-made as designed scenes or captured screens (less faithful).
 * - budget: the cheapest resolution; consecutive filmed shots of one setting share a clip (split into clips the model can make,
 *   `popost video shots --onto` cuts them apart again).
 * - premium: the best resolution of the model; one clip per filmed shot.
 */
import type { Runner } from './popost';
import type { ShotNeed, TemplateInfo } from './template';

export interface ModelInfo {
  readonly id: string;
  readonly label?: string;
  readonly isDefault: boolean;
  readonly min: number;
  readonly max: number;
  /** credits per second by resolution, cheapest first */
  readonly prices: readonly { readonly resolution: string; readonly perSecond: number }[];
}

export interface Clip {
  /** the shots (0-based) the clip fills */
  readonly shots: readonly number[];
  /** seconds the shots show */
  readonly shown: number;
  /** seconds asked of the model (at least its minimum, whole seconds) */
  readonly seconds: number;
}

export interface Tier {
  readonly tier: 'free' | 'budget' | 'premium';
  readonly model?: string;
  readonly resolution?: string;
  readonly perSecond?: number;
  readonly clips: readonly Clip[];
  readonly seconds: number;
  readonly credits: number;
  readonly note: string;
}

export interface Quote {
  readonly ok: true;
  readonly model: ModelInfo;
  readonly shots: { readonly clip: number; readonly capture: number; readonly scene: number };
  readonly tiers: readonly Tier[];
  readonly balance: number | null;
  readonly next: string;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The models of `popost video generate --models`, each with its price per second by resolution. */
export const parseModels = (json: unknown): ModelInfo[] => {
  const models = isObj(json) && Array.isArray(json.models) ? json.models.filter(isObj) : [];
  return models.flatMap((m) => {
    const secs = isObj(m.seconds) ? m.seconds : {};
    const credits = isObj(m.credits) ? m.credits : {};
    if (credits.unit !== 'second' || !isObj(credits.perResolution)) return [];
    const prices = Object.entries(credits.perResolution)
      .filter(([, v]) => typeof v === 'number')
      .map(([resolution, v]) => ({ resolution, perSecond: v as number }))
      .sort((a, b) => a.perSecond - b.perSecond);
    if (!prices.length) return [];
    return [{
      id: String(m.id),
      label: typeof m.label === 'string' ? m.label : undefined,
      isDefault: m.default === true,
      min: Number(secs.min) || 1,
      max: Number(secs.max) || 60,
      prices,
    }];
  });
};

const ask = (shown: number, m: ModelInfo): number => Math.max(m.min, Math.ceil(shown - 1e-9));

/** One clip per filmed shot. */
export const clipsPerShot = (shots: readonly ShotNeed[], m: ModelInfo): Clip[] =>
  shots.filter((s) => s.need === 'clip').map((s) => ({ shots: [s.index], shown: round1(s.seconds), seconds: ask(s.seconds, m) }));

/** The words of a layout that say what is filmed (three letters or more), for comparing settings. */
const layoutWords = (layout?: string): Set<string> =>
  new Set((layout ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3));

/**
 * Two shots are filmed in one setting when the reading describes their layouts with mostly the same words (Jaccard
 * 0.6 or more), or when either has no description. A generated clip is asked for one setting at a time.
 */
export const sameSetting = (a?: string, b?: string): boolean => {
  const wa = layoutWords(a);
  const wb = layoutWords(b);
  if (!wa.size || !wb.size) return true;
  const shared = [...wa].filter((w) => wb.has(w)).length;
  return shared / (wa.size + wb.size - shared) >= 0.6;
};

/** Consecutive filmed shots of one setting share a clip, as long as the model can make it in one call. */
export const clipsPerRun = (shots: readonly ShotNeed[], m: ModelInfo): Clip[] => {
  const clips: Clip[] = [];
  let run: ShotNeed[] = [];
  const flush = () => {
    if (!run.length) return;
    const shown = run.reduce((n, s) => n + s.seconds, 0);
    clips.push({ shots: run.map((s) => s.index), shown: round1(shown), seconds: ask(shown, m) });
    run = [];
  };
  for (const s of shots) {
    if (s.need !== 'clip') {
      flush();
      continue;
    }
    const shown = run.reduce((n, r) => n + r.seconds, 0);
    const prev = run.at(-1);
    if (prev && (shown + s.seconds > m.max || !sameSetting(prev.layout, s.layout))) flush();
    run.push(s);
  }
  flush();
  return clips;
};

/** popost.ai prices each clip on its own and rounds it up to whole credits (4 s at 4.1 = 17): the estimate does the same. */
export const clipCredits = (seconds: number, perSecond: number): number => Math.ceil(round1(seconds * perSecond) - 1e-9);

const tier = (name: Tier['tier'], m: ModelInfo, price: ModelInfo['prices'][number], clips: Clip[], note: string): Tier => {
  const seconds = clips.reduce((n, c) => n + c.seconds, 0);
  const credits = clips.reduce((n, c) => n + clipCredits(c.seconds, price.perSecond), 0);
  return { tier: name, model: m.id, resolution: price.resolution, perSecond: price.perSecond, clips, seconds, credits, note };
};

export const quote = (tpl: TemplateInfo, models: readonly ModelInfo[], opts: { model?: string; balance?: number | null } = {}): Quote => {
  const m = opts.model ? models.find((x) => x.id === opts.model) : models.find((x) => x.isDefault) ?? models[0];
  if (!m) throw new Error(opts.model ? `no model '${opts.model}' in popost video generate --models` : 'popost video generate --models listed no model priced per second');
  const count = (need: ShotNeed['need']) => tpl.shots.filter((s) => s.need === need).length;
  const cheapest = m.prices[0] as ModelInfo['prices'][number];
  const best = m.prices[m.prices.length - 1] as ModelInfo['prices'][number];
  const tiers: Tier[] = [
    { tier: 'free', clips: [], seconds: 0, credits: 0, note: 'không sinh clip: cảnh quay làm bằng đồ hoạ (scene) hoặc quay giao diện; rẻ nhất nhưng kém giống video mẫu ở các cảnh quay thật' },
    tier('budget', m, cheapest, clipsPerRun(tpl.shots, m), 'các cảnh quay liền nhau cùng bối cảnh dùng chung một clip (popost video shots --onto cắt lại), độ phân giải thấp nhất'),
    tier('premium', m, best, clipsPerShot(tpl.shots, m), 'mỗi cảnh quay một clip, độ phân giải cao nhất của model'),
  ];
  const balance = opts.balance ?? null;
  return {
    ok: true,
    model: m,
    shots: { clip: count('clip'), capture: count('capture'), scene: count('scene') },
    tiers,
    balance,
    next: 'Ước tính để chọn mức. Trước khi sinh, popost báo giá chính xác từng clip (exit code 3) và chỉ chạy với --confirm --max-credits N sau khi người dùng đồng ý.',
  };
};

/** Fetches the models and, when an account is connected, the balance; then quotes. */
export const quoteWith = async (run: Runner, env: NodeJS.ProcessEnv, tpl: TemplateInfo, model?: string): Promise<Quote> => {
  const [models, account] = await Promise.all([run(['video', 'generate', '--models'], { env }), run(['account'], { env })]);
  if (models.code !== 0) throw new Error(`popost video generate --models failed: ${models.stderr.trim() || models.stdout.trim()}`);
  const acc = isObj(account.json) && isObj(account.json.credits) ? account.json.credits : undefined;
  const balance = acc && typeof acc.balance === 'number' ? acc.balance : null;
  return quote(tpl, parseModels(models.json), { model, balance });
};

const NAMES: Record<Tier['tier'], string> = { free: '0 đồng', budget: 'Tiết kiệm', premium: 'Cao cấp' };

export const formatQuote = (q: Quote, tpl: TemplateInfo): string => {
  const lines: string[] = [];
  lines.push(`rk quote: ${tpl.shots.length} cảnh, ${(tpl.frames / tpl.canvas.fps).toFixed(1)} s · cần quay ${q.shots.clip}, quay màn hình ${q.shots.capture}, đồ hoạ ${q.shots.scene}`);
  lines.push(`model: ${q.model.label ?? q.model.id} (${q.model.id}), clip ${q.model.min}-${q.model.max} s, tính theo giây`);
  lines.push('');
  for (const t of q.tiers) {
    const head = t.tier === 'free'
      ? `${NAMES[t.tier]}: 0 credits`
      : `${NAMES[t.tier]}: ${t.credits} credits · ${t.clips.length} clip, ${t.seconds} s · ${t.resolution}, ${t.perSecond} credits/s`;
    lines.push(head);
    for (const c of t.clips) lines.push(`    clip ${c.seconds} s cho cảnh ${c.shots.map((i) => i + 1).join(', ')} (hiện ${c.shown} s): ${clipCredits(c.seconds, t.perSecond ?? 0)} credits`);
    lines.push(`    ${t.note}`);
  }
  lines.push('');
  lines.push(q.balance === null ? 'số dư: chưa kết nối tài khoản popost.ai' : `số dư: ${q.balance} credits`);
  lines.push(q.next);
  return lines.join('\n') + '\n';
};
