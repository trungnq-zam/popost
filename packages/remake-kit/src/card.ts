/**
 * `rk card <video | postbundle | work-dir>` (P3-2): a one-screen card of a video, made from the free reading on this
 * machine (rk analyze without --max-credits: the local text reader and transcriber, no paid analysis): the kind of
 * opening, the number of shots and the pace, the on-screen text, the speech, how hard a remake is and what it would
 * cost at three tiers. Writes card.json and card.html into the work directory, which a remake can then go on from
 * (rk plan). Aim: under 2 minutes for a 30-second video, no credits.
 *
 * Input: a video file; a PostBundle of `popost link parse` (postbundle.json with its video.mp4, the post's title,
 * author and numbers); or a work directory rk analyze already read (nothing is read again).
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { analyze, defaultDir, loadReading } from './analyze';
import { cleanLine, draftElements, needsFromDraft, overlayLines, type Reading } from './draft';
import type { Runner } from './popost';
import type { Quote } from './quote';
import { hookKind } from './report';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): Json | undefined => {
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    return isObj(j) ? j : undefined;
  } catch {
    return undefined;
  }
};

export interface CardSource {
  readonly input: string;
  readonly platform?: string;
  readonly url?: string;
  readonly title?: string;
  readonly author?: string;
  readonly publishedAt?: string;
  readonly stats?: Readonly<Record<string, number>>;
}

export interface Card {
  readonly source: CardSource;
  readonly seconds: number;
  readonly size: string;
  readonly shots: number;
  readonly hook: { readonly text?: string; readonly kind?: string; readonly at?: number };
  readonly pace: { readonly secondsPerShot: number; readonly cutsPer10s: number; readonly shortest: number; readonly longest: number; readonly transitions: Readonly<Record<string, number>> };
  readonly text: { readonly lines: number; readonly avgChars: number; readonly position?: string; readonly sizePct?: number };
  readonly speech: readonly string[];
  readonly difficulty: { readonly level: 'dễ' | 'vừa' | 'khó'; readonly clips: number; readonly clipSeconds: number; readonly captures: number; readonly scenes: number; readonly reasons: readonly string[] };
  readonly cost?: { readonly free: number; readonly budget: number; readonly premium: number; readonly model: string; readonly balance: number | null };
  readonly elapsedSeconds?: number;
}

const round = (x: number, d = 1): number => Math.round(x * 10 ** d) / 10 ** d;
const dec = (n: number): string => String(n).replace('.', ',');

/** popost's speech kinds, as a reader says them. */
export const SPEECH: Record<string, string> = { narration: 'lời dẫn', 'on-camera': 'người nói trước ống kính', exhibit: 'âm thanh gốc trình diễn', fragments: 'vài mảnh lời ngắn', none: 'không có lời' };
export const speechText = (kinds: readonly string[]): string => kinds.map((k) => SPEECH[k] ?? k).join(', ') || 'chưa rõ';

/** Where most lines sit: the band of the frame their centres fall in. */
const band = (y: number): string => (y < 0.33 ? 'trên' : y > 0.66 ? 'dưới' : 'giữa');

/** The card of a reading: its draft says which shots need clips; the quote, when there is one, the cost. */
export const cardFrom = (reading: Reading, draft: Json, q: Quote | undefined, source: CardSource): Card => {
  const fps = reading.fps || 30;
  const seconds = reading.frames / fps;
  const lengths = reading.shots.map((s) => (s.end - s.start) / fps);
  const lines = overlayLines(reading);
  const first = lines[0];
  const hookText = first ? cleanLine(first.text) : undefined;
  const transitions: Record<string, number> = {};
  for (const c of reading.cuts.values()) transitions[c.kind] = (transitions[c.kind] ?? 0) + 1;
  const bands = lines.map((l) => band((l.box[1] ?? 0) + (l.box[3] ?? 0) / 2));
  const top = [...new Set(bands)].map((b) => [b, bands.filter((x) => x === b).length] as const).sort((a, b) => b[1] - a[1])[0];
  const needs = needsFromDraft(reading, draft).shots;
  const clipShots = needs.filter((n) => n.need === 'clip');
  const reasons: string[] = [];
  const onCamera = reading.speechKinds.includes('on-camera');
  if (onCamera) reasons.push('có người nói trước ống kính: clip phải có người nói đúng lời (khó giữ khẩu hình)');
  if (reading.speechKinds.includes('narration')) reasons.push('có lời dẫn: cần giọng đọc (popost.ai hoặc dịch vụ của bạn)');
  if (clipShots.length) reasons.push(`${clipShots.length} cảnh quay cần clip (${dec(round(clipShots.reduce((n, s) => n + s.seconds, 0)))} giây)`);
  if (needs.some((n) => n.need === 'capture')) reasons.push(`${needs.filter((n) => n.need === 'capture').length} cảnh quay màn hình (miễn phí)`);
  if (!clipShots.length && !onCamera) reasons.push('chỉ đồ hoạ và quay màn hình: làm được ở mức 0 đồng');
  const level = onCamera || clipShots.length >= 4 ? 'khó' : clipShots.length || reading.speechKinds.includes('narration') ? 'vừa' : 'dễ';
  const tier = (t: string) => q?.tiers.find((x) => x.tier === t)?.credits ?? 0;
  return {
    source,
    seconds: round(seconds, 2),
    size: `${reading.width}×${reading.height}`,
    shots: reading.shots.length,
    hook: { ...(hookText ? { text: hookText, kind: hookKind(hookText), at: round((first?.start ?? 0) / fps) } : {}) },
    pace: {
      secondsPerShot: round(seconds / Math.max(1, reading.shots.length)),
      cutsPer10s: round((Math.max(0, reading.shots.length - 1) / Math.max(0.1, seconds)) * 10),
      shortest: round(Math.min(...lengths, seconds)),
      longest: round(Math.max(...lengths, 0)),
      transitions,
    },
    text: {
      lines: lines.length,
      avgChars: lines.length ? Math.round(lines.reduce((n, l) => n + cleanLine(l.text).length, 0) / lines.length) : 0,
      ...(top ? { position: top[0] } : {}),
      ...(lines.length ? { sizePct: round((lines.reduce((n, l) => n + l.size, 0) / lines.length) * 100) } : {}),
    },
    speech: reading.speechKinds,
    difficulty: { level, clips: clipShots.length, clipSeconds: round(clipShots.reduce((n, s) => n + s.seconds, 0)), captures: needs.filter((n) => n.need === 'capture').length, scenes: needs.filter((n) => n.need === 'scene').length, reasons },
    ...(q ? { cost: { free: tier('free'), budget: tier('budget'), premium: tier('premium'), model: q.model.label ?? q.model.id, balance: q.balance ?? null } } : {}),
  };
};

/** The source of a PostBundle: platform, link, title, author, numbers, and where its video is. */
export const bundleSource = (file: string): { source: CardSource; video?: string } => {
  const b = readJson(file) ?? {};
  const author = isObj(b.author) ? String(b.author.handle ?? b.author.name ?? '') : '';
  const stats = isObj(b.stats) ? Object.fromEntries(Object.entries(b.stats).filter(([, v]) => typeof v === 'number')) as Record<string, number> : undefined;
  const video = (Array.isArray(b.resources) ? b.resources.filter(isObj) : []).find((r) => r.kind === 'video' && typeof r.path === 'string');
  return {
    source: {
      input: file,
      ...(typeof b.platform === 'string' ? { platform: b.platform } : {}),
      ...(typeof b.sourceURL === 'string' && b.sourceURL ? { url: b.sourceURL } : {}),
      ...(typeof b.title === 'string' && b.title ? { title: b.title } : {}),
      ...(author ? { author } : {}),
      ...(typeof b.publishedAt === 'string' ? { publishedAt: b.publishedAt } : {}),
      ...(stats && Object.keys(stats).length ? { stats } : {}),
    },
    ...(video ? { video: resolve(dirname(file), video.path as string) } : {}),
  };
};

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const num = (n: number): string => new Intl.NumberFormat('vi-VN').format(n);

export const cardHtml = (c: Card, opening?: string): string => {
  const rows: [string, string][] = [
    ['Mở đầu', c.hook.text ? `<strong>${esc(c.hook.kind ?? '')}</strong>: “${esc(c.hook.text)}” <span class="sub">(lúc ${dec(c.hook.at ?? 0)} s)</span>` : '<span class="sub">không có chữ chèn lên hình</span>'],
    ['Cảnh, nhịp', `${c.shots} cảnh trong ${dec(c.seconds)} s · ${dec(c.pace.secondsPerShot)} s/cảnh · ${dec(c.pace.cutsPer10s)} lần cắt/10 s · ngắn nhất ${dec(c.pace.shortest)} s, dài nhất ${dec(c.pace.longest)} s`],
    ['Chuyển cảnh', Object.entries(c.pace.transitions).map(([k, v]) => `${esc(k)} ×${v}`).join(', ') || '—'],
    ['Chữ trên hình', c.text.lines ? `${c.text.lines} dòng, trung bình ${c.text.avgChars} ký tự, chủ yếu ở ${c.text.position ?? '—'}, cao ${dec(c.text.sizePct ?? 0)}% khung` : 'không có'],
    ['Lời nói', esc(speechText(c.speech))],
    ['Độ khó', `<strong>${c.difficulty.level}</strong><ul>${c.difficulty.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`],
    ['Chi phí remake', c.cost ? `0 đồng: ${num(c.cost.free)} · tiết kiệm: ${num(c.cost.budget)} · cao cấp: ${num(c.cost.premium)} credits <span class="sub">(${esc(c.cost.model)}, ước tính thô từ bản đọc)</span>` : '<span class="sub">chưa có giá model (popost video generate --models)</span>'],
  ];
  const s = c.source;
  const stats = s.stats ? Object.entries(s.stats).map(([k, v]) => `${esc(k)} ${num(v)}`).join(' · ') : '';
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`Thẻ ${s.title ?? basename(s.input)}`)}</title>
<style>
:root{--page:#f9f9f9;--surface:#fff;--ink:#191919;--ink-2:#666;--line:#e7e7e7;--border:rgba(11,11,11,.1);color-scheme:light}
@media (prefers-color-scheme:dark){:root{--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink-2:#9c9c9c;--line:#303030;--border:rgba(255,255,255,.1);color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px 40px}h1{font-size:22px;line-height:1.3;margin:0 0 4px}.sub{color:var(--ink-2)}
.card{display:grid;grid-template-columns:minmax(0,200px) 1fr;gap:20px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px;margin-top:16px}
.card img{width:100%;border-radius:8px;display:block}@media (max-width:560px){.card{grid-template-columns:1fr}.card img{max-width:200px}}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;vertical-align:top;padding:7px 8px;border-bottom:1px solid var(--line)}th{color:var(--ink-2);font-weight:500;width:120px}
ul{margin:4px 0 0;padding-left:18px}footer{color:var(--ink-2);font-size:13px;margin-top:20px}
</style></head><body><main>
<h1>${esc(s.title ?? basename(s.input))}</h1>
<p class="sub">${esc([s.platform, s.author, s.publishedAt?.slice(0, 10), c.size].filter(Boolean).join(' · '))}${stats ? ` · ${stats}` : ''}${s.url ? ` · <a href="${esc(s.url)}">link gốc</a>` : ''}</p>
<section class="card">
${opening ? `<img src="${esc(opening)}" alt="Khung hình lúc dòng chữ mở đầu hiện lên">` : '<div></div>'}
<table><tbody>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</tbody></table>
</section>
<footer>rk card: đọc trên máy, 0 credits${c.elapsedSeconds !== undefined ? ` · ${dec(c.elapsedSeconds)} giây` : ''}. Nguồn hình từng cảnh và chi phí là ước tính từ số đo, hay sai với cảnh quay cận tay cầm: kiểm lại trong ANALYZE.md trước khi remake.</footer>
</main></body></html>
`;
};

export interface CardResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly dir?: string;
  readonly card?: Card;
  readonly files?: readonly string[];
  readonly next?: readonly string[];
}

/** Reads (or reuses) the video and writes card.json and card.html. */
export const makeCard = async (run: Runner, env: NodeJS.ProcessEnv, o: { input: string; dir?: string }, clock: () => number = Date.now): Promise<CardResult> => {
  const started = clock();
  const input = resolve(o.input);
  if (!existsSync(input)) return { ok: false, code: 2, error: `không có ${input}` };
  let source: CardSource = { input };
  let dir: string;
  let quote: Quote | undefined;
  const isDir = statSync(input).isDirectory();
  const bundleFile = isDir && existsSync(join(input, 'postbundle.json')) ? join(input, 'postbundle.json') : !isDir && basename(input) === 'postbundle.json' ? input : undefined;
  if (isDir && !bundleFile) {
    // a work directory rk analyze read: nothing to read again
    if (!existsSync(join(input, 'ref', 'measure.json'))) return { ok: false, code: 1, error: `${input} không phải thư mục rk analyze đã đọc (thiếu ref/measure.json) hay thư mục có postbundle.json` };
    dir = input;
    const a = readJson(join(dir, 'analyze.json'));
    quote = isObj(a?.quote) ? (a.quote as unknown as Quote) : undefined;
    const old = readJson(join(dir, 'card.json'));
    if (old && isObj(old.source)) source = old.source as unknown as CardSource;
  } else {
    let video = input;
    if (bundleFile) {
      const b = bundleSource(bundleFile);
      if (!b.video || !existsSync(b.video)) return { ok: false, code: 1, error: 'PostBundle không có video (link parse với --no-video, hoặc nền tảng chỉ cho ảnh bìa): cần file video để đọc' };
      source = b.source;
      video = b.video;
    }
    dir = resolve(o.dir ?? (bundleFile ? join(dirname(bundleFile), 'card') : defaultDir(video)));
    const r = await analyze(run, env, { input: video, dir });
    if (!r.ok) return { ok: false, code: r.code, error: r.error, dir };
    quote = r.quote;
  }
  const ref = join(dir, 'ref');
  const reading = loadReading(ref);
  const draft = readJson(join(ref, 'elements.json')) ?? readJson(join(ref, 'elements.draft.json')) ?? draftElements(reading);
  const base = cardFrom(reading, draft, quote, source);
  // one frame, at the opening line (or half a second in): ref/opening.jpg is a sheet of many frames
  const reference = join(dir, 'reference.mp4');
  let cover: string | undefined;
  if (existsSync(reference)) {
    const look = await run(['video', 'look', reference, '--at', String(Math.max(0.1, base.hook.at ?? 0.5)), '--out', join(dir, 'card-look')], { env, timeoutMs: 120_000 });
    if (look.code === 0 && existsSync(join(dir, 'card-look', 'at-01.jpg'))) cover = 'card-look/at-01.jpg';
  }
  cover ??= existsSync(join(ref, 'opening.jpg')) ? 'ref/opening.jpg' : undefined;
  const card: Card = { ...base, elapsedSeconds: round((clock() - started) / 1000) };
  writeFileSync(join(dir, 'card.json'), JSON.stringify(card, null, 2));
  writeFileSync(join(dir, 'card.html'), cardHtml(card, cover));
  return {
    ok: true,
    code: 0,
    dir,
    card,
    files: [join(dir, 'card.json'), join(dir, 'card.html')],
    next: [`Mở ${join(dir, 'card.html')}.`, `Remake tiếp từ thư mục này: sửa ref/elements.draft.json theo khung hình (ANALYZE.md), rồi rk plan ${dir}.`],
  };
};
