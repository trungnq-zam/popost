/**
 * `rk radar` (P3-1): which videos of a niche went furthest beyond their accounts this week, to pick references from.
 *
 *   rk radar add <file|folder>... [--niche N] [--followers N] [--at ISO] [--dir RADAR]
 *   rk radar top [--niche N] [--week 2026-W52 | --days 7] [--limit 20] [--dir RADAR] [--json]
 *   rk radar cards [--niche N] [--week ...] [--limit 5] [--dir RADAR]
 *
 * Sources: a CSV (one row per video and reading: url, niche, views, followers, likes, comments, shares, title, author,
 * published_at, measured_at; the headers may vary, see COLUMNS), a list of links (.txt, one per line: they wait for
 * numbers), or a PostBundle of `popost link parse` (its stats, author, publish time and video). popost.ai's My
 * Inspirations has no public endpoint to list them, so they come in as PostBundles or a CSV.
 * Score = views ÷ followers (how far a video went beyond its own audience); with two readings, the growth in views a day.
 * Everything is kept in <RADAR>/radar.json; rk radar top writes top-<week>.html and .json beside it.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { bundleSource, makeCard } from './card';
import type { Runner } from './popost';

export interface Measure {
  readonly at: string;
  readonly views: number;
  readonly followers?: number;
  readonly likes?: number;
  readonly comments?: number;
  readonly shares?: number;
  readonly source: 'csv' | 'bundle';
}

export interface RadarItem {
  readonly id: string;
  url?: string;
  platform?: string;
  niche: string;
  title?: string;
  author?: string;
  publishedAt?: string;
  firstSeen: string;
  /** a local copy of the video (from a PostBundle), for rk radar cards */
  video?: string;
  /** the card rk radar cards made, and what it says */
  card?: { readonly dir: string; readonly hook?: string; readonly hookKind?: string; readonly shots: number; readonly difficulty: string; readonly budget?: number };
  measures: Measure[];
}

export interface RadarStore {
  items: Record<string, RadarItem>;
}

export const radarFile = (dir: string): string => join(dir, 'radar.json');
export const readRadar = (dir: string): RadarStore => (existsSync(radarFile(dir)) ? (JSON.parse(readFileSync(radarFile(dir), 'utf8')) as RadarStore) : { items: {} });
export const writeRadar = (dir: string, store: RadarStore): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${radarFile(dir)}.tmp`, JSON.stringify(store, null, 2));
  renameSync(`${radarFile(dir)}.tmp`, radarFile(dir));
};

// ---------------------------------------------------------------- reading the sources

/** RFC 4180 CSV: quoted fields, doubled quotes, commas, CRLF or LF. */
export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i] as string;
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',' || ch === ';' || ch === '\t') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
};

/** Header names each column may come under (lower case, spaces and dashes as underscores). */
export const COLUMNS: Record<string, readonly string[]> = {
  url: ['url', 'link', 'video_url', 'post_url', 'liên_kết'],
  niche: ['niche', 'ngách', 'category', 'chủ_đề'],
  views: ['views', 'view_count', 'plays', 'play_count', 'lượt_xem'],
  followers: ['followers', 'follower_count', 'fans', 'follower', 'subscribers'],
  likes: ['likes', 'like_count', 'lượt_thích', 'thích'],
  comments: ['comments', 'comment_count', 'bình_luận'],
  shares: ['shares', 'share_count', 'chia_sẻ'],
  title: ['title', 'caption', 'description', 'tiêu_đề'],
  author: ['author', 'handle', 'account', 'creator', 'tài_khoản'],
  platform: ['platform', 'nền_tảng'],
  publishedAt: ['published_at', 'publishedat', 'posted_at', 'date', 'ngày_đăng'],
  at: ['measured_at', 'at', 'scraped_at', 'ngày_đo'],
};

/**
 * A count as social tools write it: 1234567, 1.234.567, 1,234,567, 12.3K, 1,2M, 3B. Without K/M/B every separator is
 * dropped (views are whole numbers); with one the comma is a decimal point.
 */
export const parseCount = (raw: string | undefined): number | undefined => {
  const s = (raw ?? '').trim().replace(/\s+/g, '');
  if (!s) return undefined;
  const m = /^(\d+(?:[.,]\d+)?)([kKmMbB])$/.exec(s);
  if (m) return Math.round(Number((m[1] as string).replace(',', '.')) * ({ k: 1e3, m: 1e6, b: 1e9 } as Record<string, number>)[(m[2] as string).toLowerCase()]!);
  const digits = s.replace(/[.,_]/g, '');
  return /^\d+$/.test(digits) ? Number(digits) : undefined;
};

export const platformOf = (url: string): string | undefined => {
  const host = /^https?:\/\/([^/]+)/i.exec(url)?.[1]?.toLowerCase() ?? '';
  const known: [RegExp, string][] = [[/tiktok\.com$/, 'tiktok'], [/douyin\.com$/, 'douyin'], [/instagram\.com$/, 'instagram'], [/(youtube\.com|youtu\.be)$/, 'youtube'], [/(x\.com|twitter\.com)$/, 'x'], [/facebook\.com$/, 'facebook'], [/xiaohongshu\.com$|xhslink\.com$/, 'xiaohongshu'], [/threads\.net$|threads\.com$/, 'threads']];
  return known.find(([re]) => re.test(host))?.[1];
};

/** The address that names a video: scheme and host in lower case, no tracking query (YouTube keeps v=). */
export const normalizeUrl = (url: string): string => {
  try {
    const u = new URL(url.trim());
    const v = u.searchParams.get('v');
    return `${u.protocol}//${u.host.toLowerCase().replace(/^(www|m|vm)\./, '')}${u.pathname.replace(/\/+$/, '')}${v ? `?v=${v}` : ''}`;
  } catch {
    return url.trim();
  }
};

export const itemId = (key: string): string => createHash('sha1').update(key).digest('hex').slice(0, 10);

export interface AddOptions {
  readonly niche?: string;
  readonly followers?: number;
  readonly at?: string;
  readonly now?: Date;
}

export interface AddResult {
  readonly added: number;
  readonly measured: number;
  readonly waiting: number;
  readonly problems: readonly string[];
}

const upsert = (store: RadarStore, key: string, base: Partial<RadarItem> & { niche: string }, now: string): RadarItem => {
  const id = itemId(key);
  const old = store.items[id];
  const item: RadarItem = old ?? { id, niche: base.niche, firstSeen: now, measures: [] };
  for (const [k, v] of Object.entries(base)) if (v !== undefined && v !== '' && (k !== 'niche' || !old || base.niche !== 'chưa phân loại')) (item as unknown as Record<string, unknown>)[k] = v;
  store.items[id] = item;
  return item;
};

/** A reading is kept once: the same time from the same source replaces the earlier one. */
const measure = (item: RadarItem, m: Measure): void => {
  item.measures = item.measures.filter((x) => !(x.at === m.at && x.source === m.source));
  item.measures.push(m);
  item.measures.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
};

const iso = (s: string | undefined): string | undefined => {
  if (!s?.trim()) return undefined;
  const t = Date.parse(s.trim());
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
};

/** Adds the videos of a CSV, a list of links, a PostBundle, or every postbundle.json in a folder. */
export const addSources = (dir: string, inputs: readonly string[], o: AddOptions = {}): AddResult => {
  const store = readRadar(dir);
  const now = (o.now ?? new Date()).toISOString();
  const at = iso(o.at) ?? now;
  const niche = o.niche?.trim() || 'chưa phân loại';
  const problems: string[] = [];
  let added = 0;
  let measured = 0;
  const before = new Set(Object.keys(store.items));
  const files: string[] = [];
  for (const raw of inputs) {
    const p = resolve(raw);
    if (!existsSync(p)) {
      problems.push(`không có ${p}`);
      continue;
    }
    if (statSync(p).isDirectory()) {
      const found = readdirSync(p, { recursive: true }).map(String).filter((f) => basename(f) === 'postbundle.json').map((f) => join(p, f));
      if (!found.length) problems.push(`${p}: không có postbundle.json nào`);
      files.push(...found);
    } else files.push(p);
  }
  for (const file of files) {
    if (basename(file) === 'postbundle.json' || file.endsWith('.json')) {
      const { source, video } = bundleSource(file);
      const key = source.url ? normalizeUrl(source.url) : file;
      const item = upsert(store, key, { niche, url: source.url, platform: source.platform, title: source.title, author: source.author, publishedAt: iso(source.publishedAt), video }, now);
      const views = source.stats?.views;
      if (views !== undefined) {
        measure(item, { at, views, ...(o.followers !== undefined ? { followers: o.followers } : {}), ...(source.stats?.likes !== undefined ? { likes: source.stats.likes } : {}), ...(source.stats?.comments !== undefined ? { comments: source.stats.comments } : {}), ...(source.stats?.shares !== undefined ? { shares: source.stats.shares } : {}), source: 'bundle' });
        measured++;
      } else problems.push(`${file}: bundle không có số lượt xem (stats.views)`);
    } else if (file.endsWith('.csv')) {
      const rows = parseCsv(readFileSync(file, 'utf8'));
      const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
      const col = (name: string) => header.findIndex((h) => (COLUMNS[name] ?? []).includes(h));
      const idx = Object.fromEntries(Object.keys(COLUMNS).map((k) => [k, col(k)])) as Record<string, number>;
      if (idx.url! < 0) {
        problems.push(`${file}: không có cột url (một trong: ${COLUMNS.url!.join(', ')})`);
        continue;
      }
      rows.slice(1).forEach((r, i) => {
        const get = (k: string) => (idx[k]! >= 0 ? r[idx[k]!]?.trim() : undefined);
        const url = get('url');
        if (!url || !/^https?:\/\//i.test(url)) {
          problems.push(`${basename(file)} dòng ${i + 2}: url không hợp lệ`);
          return;
        }
        const item = upsert(store, normalizeUrl(url), { niche: get('niche') || niche, url, platform: get('platform') || platformOf(url), title: get('title'), author: get('author'), publishedAt: iso(get('publishedAt')) }, now);
        const views = parseCount(get('views'));
        if (views === undefined) return;
        const followers = parseCount(get('followers')) ?? o.followers;
        const likes = parseCount(get('likes'));
        const comments = parseCount(get('comments'));
        const shares = parseCount(get('shares'));
        measure(item, { at: iso(get('at')) ?? at, views, ...(followers !== undefined ? { followers } : {}), ...(likes !== undefined ? { likes } : {}), ...(comments !== undefined ? { comments } : {}), ...(shares !== undefined ? { shares } : {}), source: 'csv' });
        measured++;
      });
    } else {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const url = line.trim().split(/\s+/)[0];
        if (url && /^https?:\/\//i.test(url)) upsert(store, normalizeUrl(url), { niche, url, platform: platformOf(url) }, now);
      }
    }
  }
  added = Object.keys(store.items).filter((id) => !before.has(id)).length;
  writeRadar(dir, store);
  const waiting = Object.values(store.items).filter((i) => !i.measures.length).length;
  return { added, measured, waiting, problems };
};

// ---------------------------------------------------------------- scoring

/** views ÷ followers of the latest reading that has both. */
export const score = (item: RadarItem): number | undefined => {
  const m = [...item.measures].reverse().find((x) => x.followers && x.followers > 0);
  return m ? m.views / (m.followers as number) : undefined;
};

/** Views gained a day between the last two readings at least an hour apart. */
export const growth = (item: RadarItem): number | undefined => {
  const last = item.measures.at(-1);
  if (!last) return undefined;
  const prev = [...item.measures].reverse().find((x) => Date.parse(last.at) - Date.parse(x.at) >= 3_600_000);
  if (!prev) return undefined;
  return ((last.views - prev.views) / (Date.parse(last.at) - Date.parse(prev.at))) * 86_400_000;
};

/** Monday 00:00 UTC to the next Monday of an ISO week (2026-W52). */
export const isoWeek = (w: string): { from: Date; to: Date } | undefined => {
  const m = /^(\d{4})-W(\d{2})$/.exec(w);
  if (!m) return undefined;
  const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86_400_000 + (Number(m[2]) - 1) * 7 * 86_400_000);
  return { from: monday, to: new Date(monday.getTime() + 7 * 86_400_000) };
};

export const weekOf = (d: Date): string => {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 3 - ((t.getUTCDay() + 6) % 7));
  const jan4 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round((t.getTime() - jan4.getTime()) / 86_400_000 / 7 - 3 / 7 + ((jan4.getUTCDay() + 6) % 7) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
};

export interface Ranked {
  readonly rank: number;
  readonly item: RadarItem;
  readonly views: number;
  readonly followers?: number;
  readonly score?: number;
  readonly growth?: number;
}

export interface TopResult {
  readonly window: { readonly label: string; readonly from: string; readonly to: string };
  readonly niches: readonly { readonly niche: string; readonly ranked: readonly Ranked[]; readonly unscored: number }[];
  /** links with no reading yet */
  readonly waiting: number;
}

/**
 * The videos of the window per niche, by score (views ÷ followers); those without a follower count come after, by views.
 * A video belongs to the window by its publish time, or by its last reading when the publish time is unknown.
 */
export const top = (store: RadarStore, o: { niche?: string; week?: string; days?: number; limit?: number; now?: Date } = {}): TopResult => {
  const now = o.now ?? new Date();
  const span = o.week ? isoWeek(o.week) : undefined;
  const from = span?.from ?? new Date(now.getTime() - (o.days ?? 7) * 86_400_000);
  const to = span?.to ?? now;
  const items = Object.values(store.items).filter((i) => i.measures.length && (!o.niche || i.niche === o.niche));
  // a week ends before its next Monday; the days up to now include a reading taken this very millisecond
  const end = span ? to.getTime() : to.getTime() + 1;
  const inWindow = items.filter((i) => {
    const t = Date.parse(i.publishedAt ?? (i.measures.at(-1) as Measure).at);
    return t >= from.getTime() && t < end;
  });
  const niches = [...new Set(inWindow.map((i) => i.niche))].sort().map((niche) => {
    const list = inWindow.filter((i) => i.niche === niche).map((item) => {
      const last = item.measures.at(-1) as Measure;
      const s = score(item);
      const g = growth(item);
      const f = [...item.measures].reverse().find((x) => x.followers)?.followers;
      return { item, views: last.views, ...(f !== undefined ? { followers: f } : {}), ...(s !== undefined ? { score: s } : {}), ...(g !== undefined ? { growth: g } : {}) };
    });
    list.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.views - a.views);
    const ranked = list.slice(0, o.limit ?? 20).map((r, i) => ({ rank: i + 1, ...r }));
    return { niche, ranked, unscored: list.filter((r) => r.score === undefined).length };
  });
  return { window: { label: o.week ?? `${o.days ?? 7} ngày tới ${now.toISOString().slice(0, 10)}`, from: from.toISOString(), to: to.toISOString() }, niches, waiting: Object.values(store.items).filter((i) => !i.measures.length).length };
};

// ---------------------------------------------------------------- the page

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const nf = new Intl.NumberFormat('vi-VN');
export const fmtScore = (x: number | undefined): string => (x === undefined ? '—' : `${x >= 10 ? Math.round(x) : x.toFixed(1).replace('.', ',')}×`);
const fmtGrowth = (x: number | undefined): string => (x === undefined ? '—' : `${x >= 0 ? '+' : ''}${nf.format(Math.round(x))}/ngày`);

/** Only links of the web go into an href. */
const safeUrl = (u: string | undefined): string | undefined => (u && /^https?:\/\//i.test(u) ? u : undefined);

export const topHtml = (t: TopResult, radarDir: string): string => {
  const sections = t.niches.map((n) => `<h2>${esc(n.niche)}</h2>
<div class="box"><table>
<thead><tr><th class="n">#</th><th>Video</th><th class="n">Lượt xem</th><th class="n">Follower</th><th class="n">Điểm</th><th class="n">Tăng</th><th>Thẻ</th></tr></thead>
<tbody>${n.ranked.map((r) => {
    const u = safeUrl(r.item.url);
    const name = esc(r.item.title?.slice(0, 90) || r.item.url || r.item.id);
    const card = r.item.card;
    const cardRel = card ? `${card.dir.startsWith(radarDir) ? card.dir.slice(radarDir.length + 1) : card.dir}/card.html` : undefined;
    return `<tr><td class="n">${r.rank}</td><td>${u ? `<a href="${esc(u)}">${name}</a>` : name}<br><span class="sub">${esc([r.item.platform, r.item.author, r.item.publishedAt?.slice(0, 10)].filter(Boolean).join(' · '))}</span></td><td class="n">${nf.format(r.views)}</td><td class="n">${r.followers !== undefined ? nf.format(r.followers) : '—'}</td><td class="n"><strong>${fmtScore(r.score)}</strong></td><td class="n">${fmtGrowth(r.growth)}</td><td>${card && cardRel ? `<a href="${esc(cardRel)}">${esc(card.hookKind ?? 'thẻ')}</a>, ${card.shots} cảnh, ${esc(card.difficulty)}${card.budget !== undefined ? `, ${nf.format(card.budget)} cr` : ''}` : r.item.video ? '<span class="sub">rk radar cards</span>' : '<span class="sub">cần video</span>'}</td></tr>`;
  }).join('\n')}</tbody></table>
${n.unscored ? `<p class="sub">${n.unscored} video chưa có số follower: xếp sau, theo lượt xem.</p>` : ''}</div>`).join('\n');
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Radar ${esc(t.window.label)}</title>
<style>
:root{--page:#f9f9f9;--surface:#fff;--ink:#191919;--ink-2:#666;--line:#e7e7e7;--border:rgba(11,11,11,.1);--link:#257de0;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink-2:#9c9c9c;--line:#303030;--border:rgba(255,255,255,.1);--link:#338ced;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px 40px}h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 10px}.sub{color:var(--ink-2)}
.box{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px 16px;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid var(--line)}th{color:var(--ink-2);font-weight:500}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}a{color:var(--link)}footer{color:var(--ink-2);font-size:13px;margin-top:24px}
</style></head><body><main>
<h1>Radar xu hướng</h1>
<p class="sub">${esc(`${t.window.label} (${t.window.from.slice(0, 10)} – ${t.window.to.slice(0, 10)}) · ${t.niches.reduce((n, x) => n + x.ranked.length, 0)} video`)}</p>
${sections || '<p>Chưa có video nào trong khoảng này.</p>'}
<footer>Điểm = lượt xem ÷ follower của tài khoản đăng: video đi xa bao nhiêu lần tập follower của nó. Tăng = lượt xem thêm mỗi ngày giữa hai lần đo.${t.waiting ? ` ${t.waiting} link chưa có số liệu.` : ''}</footer>
</main></body></html>
`;
};

export const writeTop = (dir: string, t: TopResult, name: string): string[] => {
  mkdirSync(dir, { recursive: true });
  const html = join(dir, `top-${name}.html`);
  const json = join(dir, `top-${name}.json`);
  writeFileSync(html, topHtml(t, resolve(dir)));
  writeFileSync(json, JSON.stringify(t, null, 2));
  return [html, json];
};

export interface CardsResult {
  readonly made: readonly { id: string; dir: string; seconds?: number }[];
  readonly failed: readonly { id: string; error: string }[];
  /** top videos without a local copy: a CSV row or a bundle parsed with --no-video */
  readonly noVideo: number;
}

/** Cards (free, on this machine) for the top videos that have a local copy and no card yet, `limit` at a time. */
export const radarCards = async (run: Runner, env: NodeJS.ProcessEnv, dir: string, o: { niche?: string; week?: string; days?: number; limit?: number; now?: Date } = {}): Promise<CardsResult> => {
  const store = readRadar(dir);
  const ranked = top(store, { ...o, limit: 20 }).niches.flatMap((n) => n.ranked);
  const picks = ranked.filter((r) => r.item.video && existsSync(r.item.video) && !r.item.card).slice(0, o.limit ?? 5);
  const made: { id: string; dir: string; seconds?: number }[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const { item } of picks) {
    const out = join(resolve(dir), 'cards', item.id);
    const r = await makeCard(run, env, { input: item.video as string, dir: out });
    if (!r.ok || !r.card) {
      failed.push({ id: item.id, error: r.error ?? 'không tạo được thẻ' });
      continue;
    }
    const c = r.card;
    store.items[item.id] = { ...store.items[item.id]!, card: { dir: out, ...(c.hook.text ? { hook: c.hook.text, hookKind: c.hook.kind } : {}), shots: c.shots, difficulty: c.difficulty.level, ...(c.cost ? { budget: c.cost.budget } : {}) } };
    writeRadar(dir, store);
    made.push({ id: item.id, dir: out, ...(c.elapsedSeconds !== undefined ? { seconds: c.elapsedSeconds } : {}) });
  }
  return { made, failed, noVideo: ranked.filter((r) => !r.item.video).length };
};
