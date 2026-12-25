/**
 * `rk report [work-dir] [--post ID]` (P2-7): a local HTML page for each posted video with its numbers, its reach
 * against the reference (views ÷ followers of each), and notes on its structure (the kind of opening, the number of
 * shots, the variant), plus an index that sets the posts side by side (which hook did better) and report.json.
 * The pages are self-contained: no script or font is loaded from anywhere.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { atDay, engagement, followersFor, metricsRows, postedAt, reach, readMetrics, relativeIndex, type MetricsStore, type Reference, type Snapshot } from './metrics';
import { aiPending, readQueue, type QueueItem } from './publish';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJsonIf = (p: string): Json | undefined => {
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    return isObj(j) ? j : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The kind of an opening line, by its words: a question, a number, a warning (a mistake, "don't"), a promise (a tip,
 * a secret, how to), or a plain statement. A rough label for comparing hooks, not a reading of meaning.
 */
export const hookKind = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim().toLowerCase();
  const word = (words: string) => new RegExp(`(^|[\\s,.!?:;"'“”(])(${words})(?=$|[\\s,.!?:;"'“”)])`, 'iu').test(t);
  if (t.includes('?')) return 'câu hỏi';
  if (/\d/.test(t)) return 'con số';
  if (word("đừng|sai|sai lầm|ngừng|tránh|không nên|dừng lại|stop|don't|never|wrong|mistake|mistakes")) return 'cảnh báo';
  if (word('bí mật|sự thật|cách|mẹo|bí quyết|secret|truth|how to|tip|tips|hack')) return 'hứa hẹn';
  return 'khẳng định';
};

export interface Structure {
  readonly hook?: string;
  readonly hookKind?: string;
  readonly shots?: number;
  readonly seconds?: number;
  readonly variant?: string;
  readonly tier?: string;
  readonly clips?: number;
  /** the format of the library the remake was planned from (rk plan --format): its id, and its name or key */
  readonly format?: string;
  readonly formatName?: string;
}

const firstCaption = (fill: Json | undefined): string | undefined => {
  const c = Array.isArray(fill?.captions) ? fill.captions[0] : undefined;
  const text = typeof c === 'string' ? c : isObj(c) && typeof c.text === 'string' ? c.text : undefined;
  return text?.replace(/\s+/g, ' ').trim() || undefined;
};

/** The variant a queued export belongs to: <work>/variants/<name>/… */
export const variantOf = (work: string, folder: string): string | undefined => {
  const rel = resolve(folder).startsWith(resolve(work) + sep) ? resolve(folder).slice(resolve(work).length + 1) : '';
  const parts = rel.split(/[\\/]/);
  return parts[0] === 'variants' && parts[1] ? parts[1] : undefined;
};

const timeline = (work: string): { shots?: number; seconds?: number; job?: string } => {
  const tpl = readJsonIf(join(work, 'template', 'template.json'));
  if (!tpl) return {};
  const shots = Array.isArray(tpl.shots) ? tpl.shots : [];
  const fps = isObj(tpl.canvas) ? Number(tpl.canvas.fps) || 30 : 30;
  const frames = Number(tpl.frames) || shots.reduce((n: number, s) => n + (isObj(s) ? Number(s.frames) || 0 : 0), 0);
  const first = shots[0];
  const job = isObj(first) && isObj(first.elements) && typeof first.elements.job === 'string' ? first.elements.job : undefined;
  return { shots: shots.length, seconds: frames / fps, job };
};

/** The remake's structure: its first caption (of the variant's fill when it is one), shots, length, tier and clips. */
export const structureOf = (work: string, item: QueueItem): Structure => {
  const variant = variantOf(work, item.folder);
  const fill = readJsonIf(variant ? join(work, 'variants', variant, 'fill.json') : join(work, 'fill.json'));
  const plan = readJsonIf(join(work, 'plan.json'));
  const hook = firstCaption(fill);
  const t = timeline(work);
  const shots = Array.isArray(fill?.shots) ? fill.shots.length : t.shots;
  return {
    ...(hook ? { hook, hookKind: hookKind(hook) } : {}),
    ...(shots ? { shots } : {}),
    ...(t.seconds ? { seconds: t.seconds } : {}),
    ...(variant ? { variant } : {}),
    ...(typeof plan?.tier === 'string' ? { tier: plan.tier } : {}),
    ...(typeof plan?.clips === 'number' ? { clips: plan.clips } : {}),
    ...(isObj(plan?.format) && typeof plan.format.id === 'string' ? { format: plan.format.id, formatName: String(plan.format.name ?? plan.format.key ?? plan.format.id) } : {}),
  };
};

export interface RefStructure {
  readonly hook?: string;
  readonly hookKind?: string;
  readonly shots?: number;
  readonly seconds?: number;
  /** what the reading says the first shot does */
  readonly job?: string;
}

/** The reference's structure from the saved template: its first caption, shots, length. */
export const referenceStructure = (work: string): RefStructure => {
  const slots = readJsonIf(join(work, 'template', 'slots.json'));
  const lines = isObj(slots?.captions) && Array.isArray(slots.captions.lines) ? slots.captions.lines.filter(isObj) : [];
  const ex = lines[0] && isObj(lines[0].example) ? lines[0].example.text : undefined;
  const hook = typeof ex === 'string' ? ex.replace(/\s+/g, ' ').trim() || undefined : undefined;
  const t = timeline(work);
  return { ...(hook ? { hook, hookKind: hookKind(hook) } : {}), ...(t.shots ? { shots: t.shots } : {}), ...(t.seconds ? { seconds: t.seconds } : {}), ...(t.job ? { job: t.job } : {}) };
};

export interface Reading extends Snapshot {
  readonly day: number;
  readonly followersUsed?: number;
  readonly engagement?: number;
  readonly index?: number;
}

export interface PostReport {
  readonly id: string;
  readonly platform: string;
  readonly state: string;
  readonly postId?: string;
  readonly postedAt: string;
  readonly day: number;
  readonly due: boolean;
  readonly readings: readonly Reading[];
  readonly last?: Reading;
  readonly day1?: Reading;
  readonly day7?: Reading;
  readonly structure: Structure;
}

export interface Report {
  readonly generatedAt: string;
  readonly reference?: Reference & { readonly reach?: number; readonly engagement?: number };
  readonly referenceStructure: RefStructure;
  readonly posts: readonly PostReport[];
  readonly notes: readonly string[];
}

export const buildReport = (work: string, now = new Date(), items = readQueue(work), store: MetricsStore = readMetrics(work)): Report => {
  const platformOf = (id: string) => items.find((i) => i.id === id)?.platform;
  const rows = metricsRows(items, store, now);
  const posts = rows.map((row): PostReport => {
    const item = items.find((i) => i.id === row.id) as QueueItem;
    const posted = postedAt(item, store.posts[row.id]);
    const readings = (store.posts[row.id]?.snapshots ?? []).map((s): Reading => {
      const f = followersFor(store, platformOf, row.id, s);
      const e = engagement(s);
      const ix = relativeIndex(s.views, f, store.reference);
      return { ...s, day: Math.max(0, Math.floor((Date.parse(s.at) - Date.parse(posted)) / 86_400_000)), ...(f !== undefined ? { followersUsed: f } : {}), ...(e !== undefined ? { engagement: e } : {}), ...(ix !== undefined ? { index: ix } : {}) };
    });
    const pick = (d: number) => {
      const s = atDay(readings, posted, d);
      return s ? (s as Reading) : undefined;
    };
    return {
      id: row.id,
      platform: row.platform,
      state: row.state,
      ...(row.postId ? { postId: row.postId } : {}),
      postedAt: posted,
      day: row.day,
      due: row.due,
      readings,
      ...(readings.length ? { last: readings.at(-1) } : {}),
      ...(pick(1) ? { day1: pick(1) } : {}),
      ...(pick(7) ? { day7: pick(7) } : {}),
      structure: structureOf(work, item),
    };
  });
  const ref = store.reference;
  const notes: string[] = [];
  if (!ref) notes.push('Chưa có số liệu video mẫu: rk metrics ref --views <lượt xem> --followers <follower của tài khoản đăng mẫu>.');
  if (posts.some((p) => p.last && p.last.followersUsed === undefined)) notes.push('Có bài chưa biết số follower: thêm --followers khi rk metrics add (TikTok: cấp scope user.info.stats để rk metrics fetch tự lấy).');
  if (posts.some((p) => p.due)) notes.push(`Cần đọc số (quá 24 giờ chưa có số mới): ${posts.filter((p) => p.due).map((p) => p.id).join(', ')}.`);
  if (!posts.length) notes.push('Chưa có bài nào đã đăng: rk publish run, rồi rk metrics add hoặc rk metrics fetch --live.');
  const pending = aiPending(items);
  if (pending.length) notes.push(`Bài có clip AI chưa xác nhận nhãn: ${pending.map((p) => p.id).join(', ')} (bật nhãn trong app rồi rk publish confirm <bài> --ai-label).`);
  const refEngagement = ref ? engagement(ref) : undefined;
  return {
    generatedAt: now.toISOString(),
    ...(ref ? { reference: { ...ref, ...(reach(ref.views, ref.followers) !== undefined ? { reach: reach(ref.views, ref.followers) } : {}), ...(refEngagement !== undefined ? { engagement: refEngagement } : {}) } } : {}),
    referenceStructure: referenceStructure(work),
    posts,
    notes,
  };
};

// ---------------------------------------------------------------- HTML

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const nf = new Intl.NumberFormat('vi-VN');
export const fmtNum = (n: number | undefined): string => (n === undefined ? '—' : nf.format(Math.round(n)));
export const fmtPct = (x: number | undefined): string => (x === undefined ? '—' : `${(x * 100).toFixed(1).replace('.', ',')}%`);
export const fmtIndex = (x: number | undefined): string => (x === undefined ? '—' : `${x.toFixed(2).replace('.', ',')}×`);
const fmtReach = (x: number | undefined): string => (x === undefined ? '—' : x.toFixed(2).replace('.', ','));
const fmtTime = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)} UTC`;
const fmtSec = (s: number | undefined): string => (s === undefined ? '—' : `${s.toFixed(1).replace('.', ',')} giây`);
const PLATFORM: Record<string, string> = { tiktok: 'TikTok', reels: 'Instagram Reels', shorts: 'YouTube Shorts' };

const CSS = `
:root{--page:#f9f9f9;--surface:#ffffff;--ink:#191919;--ink-2:#666666;--grid:#e7e7e7;--axis:#c2c2c2;--border:rgba(11,11,11,.10);--series:#257de0;--good:#006c10;--warn:#8a5a00;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink-2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.10);--series:#338ced;--good:#53c556;--warn:#f2b84b;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:24px;line-height:1.3;margin:0 0 4px}
h2{font-size:17px;margin:32px 0 12px}
.sub{color:var(--ink-2);margin:0}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:20px}
.tile .label{color:var(--ink-2);font-size:13px}
.tile .value{font-size:28px;font-weight:650;line-height:1.2;margin-top:4px}
.tile .note{color:var(--ink-2);font-size:13px;margin-top:2px}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--grid);vertical-align:top}
th{color:var(--ink-2);font-weight:500}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.scroll{overflow-x:auto}
.chart{position:relative}
.chart svg{display:block;width:100%;height:auto}
.chart svg:focus{outline:2px solid var(--series);outline-offset:2px;border-radius:4px}
@media (max-width:560px){.chart svg text{font-size:20px}}
.tip{position:absolute;pointer-events:none;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.12);display:none;white-space:nowrap}
.tip strong{display:block;font-size:15px}
.tip span{color:var(--ink-2)}
ul.notes{margin:0;padding-left:20px;color:var(--ink-2)}
a{color:var(--series)}
.good{color:var(--good)}.warn{color:var(--warn)}
footer{color:var(--ink-2);font-size:13px;margin-top:32px}
`;

const page = (title: string, body: string, script = ''): string => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
${body}
</main>
${script}
</body>
</html>
`;

/** 1, 2 or 5 times a power of ten, the smallest that splits `max` into at most `n` steps. */
export const niceStep = (max: number, n = 4): number => {
  if (!(max > 0)) return 1;
  const raw = max / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? 10 * p);
};

/** The views over the days since posting: one line, a dot per reading, and the views that would match the reference. */
export const viewsChart = (readings: readonly Reading[], posted: string, target?: number): string => {
  if (!readings.length) return '<p class="sub">Chưa có lần đọc số nào.</p>';
  const W = 640, H = 240, L = 64, R = 20, T = 16, B = 36;
  const xs = readings.map((r) => (Date.parse(r.at) - Date.parse(posted)) / 86_400_000);
  // the axis ends at the last reading (at least one day), so the line reaches the right edge
  const maxX = Math.max(1, ...xs);
  const maxV = Math.max(...readings.map((r) => r.views), target ?? 0);
  const step = niceStep(maxV);
  const top = Math.max(step, Math.ceil(maxV / step) * step);
  const x = (d: number) => L + (Math.max(0, d) / maxX) * (W - L - R);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const yTicks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const dayStep = maxX <= 10 ? 1 : Math.ceil(maxX / 10);
  const xTicks = Array.from({ length: Math.floor(maxX / dayStep + 1e-9) + 1 }, (_, i) => i * dayStep);
  const pts = readings.map((r, i) => [x(xs[i] as number), y(r.views)] as const);
  const path = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
  const data = readings.map((r, i) => ({ x: Number((pts[i] as readonly [number, number])[0].toFixed(1)), y: Number((pts[i] as readonly [number, number])[1].toFixed(1)), views: fmtNum(r.views), when: `Ngày ${r.day} · ${fmtTime(r.at)}` }));
  return `<div class="chart" data-chart>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Lượt xem theo ngày sau khi đăng" tabindex="0">
${yTicks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--${v === 0 ? 'axis' : 'grid'})" stroke-width="1"/><text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="var(--ink-2)" style="font-variant-numeric:tabular-nums">${esc(fmtNum(v))}</text>`).join('\n')}
${xTicks.map((d) => `<text x="${x(d).toFixed(1)}" y="${H - 12}" text-anchor="${x(d) > W - R - 24 ? 'end' : d === 0 ? 'start' : 'middle'}" font-size="12" fill="var(--ink-2)">${d === 0 ? 'đăng' : d}</text>`).join('\n')}
${target !== undefined && target > 0 ? `<line x1="${L}" x2="${W - R}" y1="${y(target).toFixed(1)}" y2="${y(target).toFixed(1)}" stroke="var(--ink-2)" stroke-width="1" stroke-dasharray="4 4"/><text x="${W - R}" y="${(y(target) - 6).toFixed(1)}" text-anchor="end" font-size="12" fill="var(--ink-2)">mức của video mẫu: ${esc(fmtNum(target))}</text>` : ''}
${pts.length > 1 ? `<path d="${path}" fill="none" stroke="var(--series)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
${pts.map(([px, py]) => `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="var(--series)" stroke="var(--surface)" stroke-width="2"/>`).join('')}
<line data-cross x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="var(--axis)" stroke-width="1" visibility="hidden"/>
<rect data-hit x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/>
</svg>
<div class="tip" data-tip><strong></strong><span></span></div>
<p class="sub">Trục ngang: số ngày sau khi đăng.</p>
<script type="application/json" data-points>${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
</div>`;
};

/** The crosshair and tooltip of the chart: snaps to the nearest reading; arrow keys step through them. */
const CHART_SCRIPT = `<script>
for (const box of document.querySelectorAll('[data-chart]')) {
  const svg = box.querySelector('svg'), tip = box.querySelector('[data-tip]'), cross = box.querySelector('[data-cross]');
  const pts = JSON.parse(box.querySelector('[data-points]').textContent);
  let cur = -1;
  const show = (i) => {
    cur = i; const p = pts[i], vb = svg.viewBox.baseVal, k = svg.getBoundingClientRect().width / vb.width;
    cross.setAttribute('x1', p.x); cross.setAttribute('x2', p.x); cross.setAttribute('visibility', 'visible');
    tip.querySelector('strong').textContent = p.views + ' lượt xem';
    tip.querySelector('span').textContent = p.when;
    tip.style.display = 'block';
    const left = Math.min(Math.max(0, p.x * k - tip.offsetWidth / 2), box.clientWidth - tip.offsetWidth);
    tip.style.left = left + 'px'; tip.style.top = Math.max(0, p.y * k - tip.offsetHeight - 12) + 'px';
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; cur = -1; };
  svg.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect(), vx = (e.clientX - r.left) * svg.viewBox.baseVal.width / r.width;
    let best = 0; pts.forEach((p, i) => { if (Math.abs(p.x - vx) < Math.abs(pts[best].x - vx)) best = i; });
    show(best);
  });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); show(Math.min(pts.length - 1, Math.max(0, cur + (e.key === 'ArrowRight' ? 1 : -1)))); }
  });
  svg.addEventListener('focus', () => show(pts.length - 1));
}
</script>`;

const tile = (label: string, value: string, note = ''): string => `<div class="card tile"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>${note ? `<div class="note">${esc(note)}</div>` : ''}</div>`;

const indexNote = (ix: number | undefined): string => (ix === undefined ? '' : ix >= 1 ? 'đi xa hơn video mẫu (theo follower)' : 'chưa bằng video mẫu (theo follower)');

export const postHtml = (r: Report, p: PostReport): string => {
  const last = p.last;
  const ref = r.reference;
  const rs = r.referenceStructure;
  const s = p.structure;
  const target = ref?.reach !== undefined && last?.followersUsed !== undefined ? ref.reach * last.followersUsed : undefined;
  const title = s.hook ?? p.id;
  const body = `<header>
<h1>${esc(title)}</h1>
<p class="sub">${esc([PLATFORM[p.platform] ?? p.platform, p.id, p.postId ? `id ${p.postId}` : '', `đăng ${fmtTime(p.postedAt)}`, `ngày thứ ${p.day}`].filter(Boolean).join(' · '))}</p>
</header>
<section class="tiles" aria-label="Số liệu mới nhất">
${tile('Lượt xem', fmtNum(last?.views), last ? `đọc ${fmtTime(last.at)}` : 'chưa đọc số')}
${tile('Tương tác', fmtPct(last?.engagement), last ? `${fmtNum(last.likes)} thích · ${fmtNum(last.comments)} bình luận · ${fmtNum(last.shares)} chia sẻ` : '')}
${tile('So với video mẫu', fmtIndex(last?.index), indexNote(last?.index))}
${tile('Follower', fmtNum(last?.followersUsed), last?.followers === undefined && last?.followersUsed !== undefined ? 'số gần nhất đã biết' : '')}
${last?.avgWatchSeconds !== undefined ? tile('Thời gian xem trung bình', fmtSec(last.avgWatchSeconds), s.seconds ? `${fmtPct(last.avgWatchSeconds / s.seconds)} độ dài video` : '') : ''}
</section>
${p.due ? `<p class="warn">Quá 24 giờ chưa có số mới: rk metrics fetch --live (TikTok) hoặc rk metrics add ${esc(p.id)} --views N.</p>` : ''}

<h2>Lượt xem theo ngày</h2>
<div class="card">${viewsChart(p.readings, p.postedAt, target)}</div>

<h2>So với video mẫu</h2>
<div class="card scroll"><table>
<thead><tr><th></th><th class="n">Bản remake</th><th class="n">Video mẫu</th></tr></thead>
<tbody>
<tr><th>Lượt xem</th><td class="n">${fmtNum(last?.views)}</td><td class="n">${fmtNum(ref?.views)}</td></tr>
<tr><th>Follower của tài khoản</th><td class="n">${fmtNum(last?.followersUsed)}</td><td class="n">${fmtNum(ref?.followers)}</td></tr>
<tr><th>Lượt xem ÷ follower</th><td class="n">${fmtReach(last ? reach(last.views, last.followersUsed) : undefined)}</td><td class="n">${fmtReach(ref?.reach)}</td></tr>
<tr><th>Tương tác</th><td class="n">${fmtPct(last?.engagement)}</td><td class="n">${fmtPct(ref?.engagement)}</td></tr>
<tr><th>Ngày 1 · ngày 7</th><td class="n">${fmtNum(p.day1?.views)} · ${fmtNum(p.day7?.views)}</td><td class="n">—</td></tr>
</tbody></table>
<p class="sub">Chỉ số so với mẫu = (lượt xem ÷ follower của bản remake) ÷ (lượt xem ÷ follower của video mẫu).${ref?.url ? ` Video mẫu: <a href="${esc(ref.url)}">${esc(ref.url)}</a>` : ''}</p>
</div>

<h2>Cấu trúc</h2>
<div class="card scroll"><table>
<thead><tr><th></th><th>Bản remake</th><th>Video mẫu</th></tr></thead>
<tbody>
<tr><th>Mở đầu</th><td>${s.hook ? `<strong>${esc(s.hookKind ?? '')}</strong>: “${esc(s.hook)}”` : '—'}</td><td>${rs.hook ? `<strong>${esc(rs.hookKind ?? '')}</strong>: “${esc(rs.hook)}”` : '—'}${rs.job ? `<br><span class="sub">${esc(rs.job)}</span>` : ''}</td></tr>
<tr><th>Số cảnh</th><td>${fmtNum(s.shots)}</td><td>${fmtNum(rs.shots)}</td></tr>
<tr><th>Độ dài</th><td>${fmtSec(s.seconds)}</td><td>${fmtSec(rs.seconds)}</td></tr>
<tr><th>Biến thể</th><td>${esc(s.variant ?? 'bản chính')}</td><td></td></tr>
<tr><th>Mức chi phí · clip sinh</th><td>${esc(s.tier ?? '—')} · ${fmtNum(s.clips)}</td><td></td></tr>
<tr><th>Định dạng</th><td>${s.format ? `${esc(s.formatName ?? s.format)} <span class="sub">${esc(s.format)}</span>` : '—'}</td><td></td></tr>
</tbody></table>
<p class="sub">Kiểu mở đầu đoán theo chữ (câu hỏi, con số, cảnh báo, hứa hẹn, khẳng định), chỉ để so các bản với nhau.</p>
</div>

<h2>Các lần đọc số</h2>
<div class="card scroll"><table>
<thead><tr><th>Thời điểm</th><th class="n">Ngày</th><th class="n">Lượt xem</th><th class="n">Thích</th><th class="n">Bình luận</th><th class="n">Chia sẻ</th><th class="n">Follower</th><th class="n">So với mẫu</th><th>Nguồn</th></tr></thead>
<tbody>
${p.readings.map((x) => `<tr><td>${esc(fmtTime(x.at))}</td><td class="n">${x.day}</td><td class="n">${fmtNum(x.views)}</td><td class="n">${fmtNum(x.likes)}</td><td class="n">${fmtNum(x.comments)}</td><td class="n">${fmtNum(x.shares)}</td><td class="n">${fmtNum(x.followersUsed)}</td><td class="n">${fmtIndex(x.index)}</td><td>${x.source === 'tiktok' ? 'TikTok API' : 'nhập tay'}</td></tr>`).join('\n') || '<tr><td colspan="9">Chưa có.</td></tr>'}
</tbody></table></div>
${r.notes.length ? `<h2>Còn thiếu</h2><ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
<footer><a href="index.html">Tất cả bài</a> · rk report · ${esc(fmtTime(r.generatedAt))}. Thời gian xem trung bình: API của TikTok không trả, nhập tay bằng --avg-watch.</footer>`;
  return page(`Báo cáo ${p.id}`, body, p.readings.length ? CHART_SCRIPT : '');
};

export const indexHtml = (r: Report): string => {
  const ref = r.reference;
  const posts = [...r.posts].sort((a, b) => (b.last?.index ?? -1) - (a.last?.index ?? -1) || (b.last?.views ?? 0) - (a.last?.views ?? 0));
  const body = `<header><h1>Báo cáo các bài đã đăng</h1>
<p class="sub">${esc(`${r.posts.length} bài · cập nhật ${fmtTime(r.generatedAt)}`)}</p></header>
<h2>Xếp theo chỉ số so với video mẫu</h2>
<div class="card scroll"><table>
<thead><tr><th>Bài</th><th>Mở đầu</th><th class="n">Ngày</th><th class="n">Ngày 1</th><th class="n">Ngày 7</th><th class="n">Mới nhất</th><th class="n">Tương tác</th><th class="n">So với mẫu</th></tr></thead>
<tbody>
${ref ? `<tr><td>Video mẫu</td><td>${esc(r.referenceStructure.hook ?? '')}</td><td class="n"></td><td class="n">—</td><td class="n">—</td><td class="n">${fmtNum(ref.views)}</td><td class="n">${fmtPct(ref.engagement)}</td><td class="n">1,00×</td></tr>` : ''}
${posts.map((p) => `<tr><td><a href="${esc(p.id)}.html">${esc(p.id)}</a><br><span class="sub">${esc(PLATFORM[p.platform] ?? p.platform)}${p.structure.variant ? ` · ${esc(p.structure.variant)}` : ''}</span></td><td>${p.structure.hook ? `<strong>${esc(p.structure.hookKind ?? '')}</strong>: ${esc(p.structure.hook)}` : '—'}</td><td class="n">${p.day}</td><td class="n">${fmtNum(p.day1?.views)}</td><td class="n">${fmtNum(p.day7?.views)}</td><td class="n">${fmtNum(p.last?.views)}${p.due ? ' <span class="warn" title="quá 24 giờ chưa có số mới">•</span>' : ''}</td><td class="n">${fmtPct(p.last?.engagement)}</td><td class="n">${fmtIndex(p.last?.index)}</td></tr>`).join('\n') || '<tr><td colspan="8">Chưa có bài nào đã đăng.</td></tr>'}
</tbody></table></div>
${r.notes.length ? `<h2>Còn thiếu</h2><ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
<footer>rk report. Chỉ số so với mẫu = (lượt xem ÷ follower) của bài ÷ (lượt xem ÷ follower) của video mẫu; • = quá 24 giờ chưa có số mới.</footer>`;
  return page('Báo cáo các bài đã đăng', body);
};

export interface ReportResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly dir?: string;
  readonly files?: readonly string[];
  readonly report?: Report;
}

/** Writes report/index.html, report/<post>.html for each post (or only --post) and report/report.json. */
export const writeReport = (dir: string, o: { post?: string; now?: Date } = {}): ReportResult => {
  const work = resolve(dir);
  if (!existsSync(join(work, 'publish', 'queue.json'))) return { ok: false, code: 1, error: `${work} chưa có hàng đợi đăng bài (publish/queue.json): rk publish add trước` };
  const report = buildReport(work, o.now ?? new Date());
  const posts = o.post ? report.posts.filter((p) => p.id === o.post) : report.posts;
  if (o.post && !posts.length) return { ok: false, code: 1, error: `không có bài đã đăng tên ${o.post} (có: ${report.posts.map((p) => p.id).join(', ') || 'chưa có'})` };
  const out = join(work, 'report');
  mkdirSync(out, { recursive: true });
  const files = [join(out, 'index.html'), join(out, 'report.json'), ...posts.map((p) => join(out, `${p.id}.html`))];
  writeFileSync(files[0] as string, indexHtml(report));
  writeFileSync(files[1] as string, JSON.stringify(report, null, 2));
  for (const p of posts) writeFileSync(join(out, `${p.id}.html`), postHtml(report, p));
  return { ok: true, code: 0, dir: out, files, report };
};
