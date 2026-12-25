import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, type Io } from '../src/main';
import { addManual, setReference } from '../src/metrics';
import { readQueue, writeQueue } from '../src/publish';
import { buildReport, fmtIndex, fmtNum, fmtPct, hookKind, niceStep, variantOf, viewsChart, writeReport } from '../src/report';
import { after, POSTED_AT, postedWork } from './posted';

describe('notes on structure', () => {
  it('labels the kind of an opening line by its words', () => {
    expect(hookKind('Bạn đang hỏi AI sai cách?')).toBe('câu hỏi');
    expect(hookKind('3 cách hỏi AI cho đúng')).toBe('con số');
    expect(hookKind('Đừng hỏi AI như vậy')).toBe('cảnh báo');
    expect(hookKind('Sai lầm khi dùng ChatGPT')).toBe('cảnh báo');
    expect(hookKind('Mẹo dùng AI ít ai biết')).toBe('hứa hẹn');
    expect(hookKind('Stop prompting like this')).toBe('cảnh báo');
    expect(hookKind('Dùng AI cho đúng')).toBe('khẳng định');
    // a word inside another is not the word: "sainte" is not "sai"
    expect(hookKind('Sainte Victoire')).toBe('khẳng định');
  });

  it('knows a variant by the folder of its export', () => {
    expect(variantOf('/w', '/w/variants/hook-b/export/tiktok')).toBe('hook-b');
    expect(variantOf('/w', '/w/export/tiktok')).toBeUndefined();
    expect(variantOf('/w', '/other/variants/x/export/tiktok')).toBeUndefined();
  });

  it('formats as Vietnamese readers write numbers', () => {
    expect(fmtNum(1234567)).toBe('1.234.567');
    expect(fmtPct(0.1234)).toBe('12,3%');
    expect(fmtIndex(1.5)).toBe('1,50×');
    expect(fmtNum(undefined)).toBe('—');
    expect([niceStep(6000), niceStep(1), niceStep(0), niceStep(73)]).toEqual([2000, 0.5, 1, 20]);
  });
});

/** The test video seven days after posting: a reading a day, the main cut and the hook-b variant. */
const weekOld = () => {
  const p = postedWork([{ id: 'tiktok-muse-1', postIds: ['7300000000000000001'] }, { id: 'tiktok-hook-b-2' }]);
  // the second post is the variant's export
  writeQueue(p.work, readQueue(p.work).map((x, i) => (i === 1 ? { ...x, folder: p.variantFolder } : x)));
  setReference(p.work, { views: 1_200_000, followers: 300_000, likes: 90_000, comments: 2_000, shares: 8_000, url: 'https://www.tiktok.com/@mau/video/1' });
  for (let d = 0; d <= 7; d++) {
    addManual(p.work, 'tiktok-muse-1', { views: 750 * d + 10, likes: 60 * d, comments: 6 * d, shares: 6 * d, followers: 1000, at: after(d, 1) });
    if (d <= 3) addManual(p.work, 'tiktok-hook-b-2', { views: 300 * d + 5, likes: 10 * d, at: after(d, 2) });
  }
  return p;
};

describe('rk report', () => {
  it('builds the numbers a week after posting: day 1, day 7, the index against the reference, the structure', () => {
    const { work } = weekOld();
    const r = buildReport(work, new Date(after(7, 3)));
    expect(r.reference).toMatchObject({ views: 1_200_000, reach: 4 });
    expect(r.reference?.engagement).toBeCloseTo(0.0833, 3);
    expect(r.referenceStructure).toEqual({ hook: 'ARECA BOOKING PMS presents', hookKind: 'khẳng định', shots: 8, seconds: 20.3, job: 'hook: the brand presents the product' });
    const [main, b] = r.posts;
    expect(main).toMatchObject({ id: 'tiktok-muse-1', day: 7, postedAt: POSTED_AT, due: false, postId: '7300000000000000001' });
    expect(main?.day1?.views).toBe(760);
    expect(main?.day7?.views).toBe(5260);
    expect(main?.last?.index).toBeCloseTo(5.26 / 4);
    expect(main?.structure).toEqual({ hook: 'Bạn đang hỏi AI sai cách?', hookKind: 'câu hỏi', shots: 8, seconds: 20.3, tier: 'budget', clips: 3 });
    // the variant: its own hook, no follower count of its own (the main post's is used), no reading for 4 days
    expect(b?.structure).toMatchObject({ variant: 'hook-b', hookKind: 'cảnh báo', hook: 'Đừng <b>hỏi</b> AI như vậy' });
    expect(b?.last?.followersUsed).toBe(1000);
    expect(b?.due).toBe(true);
    expect(b?.day7).toBeUndefined();
    expect(r.notes.some((n) => n.includes('tiktok-hook-b-2'))).toBe(true);
  });

  it('names the format a remake was planned from (rk plan --format), for the learning loop', () => {
    const { work } = weekOld();
    writeFileSync(join(work, 'plan.json'), JSON.stringify({ ok: true, tier: 'free', clips: 0, format: { id: 'f-c07a93', sample: 'muse-1-e634', key: '7–10 cảnh · 6–9 dòng · khung trong · hiệu ứng riêng', name: 'Quảng cáo <app>' } }));
    expect(buildReport(work, new Date(after(7, 3))).posts[0]?.structure).toMatchObject({ tier: 'free', format: 'f-c07a93', formatName: 'Quảng cáo <app>' });
    writeReport(work, { now: new Date(after(7, 3)) });
    expect(readFileSync(join(work, 'report', 'tiktok-muse-1.html'), 'utf8')).toContain('<tr><th>Định dạng</th><td>Quảng cáo &lt;app&gt; <span class="sub">f-c07a93</span>');
  });

  it('writes self-contained pages: the index, one page per post, report.json', () => {
    const { work } = weekOld();
    const r = writeReport(work, { now: new Date(after(7, 3)) });
    expect(r.ok).toBe(true);
    expect(r.files?.map((f) => f.slice(work.length + 1))).toEqual(['report/index.html', 'report/report.json', 'report/tiktok-muse-1.html', 'report/tiktok-hook-b-2.html']);
    const page = readFileSync(join(work, 'report', 'tiktok-muse-1.html'), 'utf8');
    expect(page).toContain('<h1>Bạn đang hỏi AI sai cách?</h1>');
    expect(page).toContain('ngày thứ 7');
    expect(page).toContain('5.260'); // views on day 7
    expect(page).toContain(fmtIndex(5260 / 1000 / 4)); // against the reference: reach 5.26 over 4
    expect(page).toContain('mức của video mẫu: 4.000'); // reach 4 × 1000 followers
    expect(page).toMatch(/<path d="M[\d.,L]+"/);
    // nothing loaded from elsewhere; the only outside address is the reference's link
    expect(page).not.toMatch(/<script[^>]+src=|<link /);
    expect(page.match(/https?:\/\/[^"<\s]+/g)).toEqual(['https://www.tiktok.com/@mau/video/1', 'https://www.tiktok.com/@mau/video/1']);
    expect(page).toContain('prefers-color-scheme:dark');
    // text from files is escaped, never markup
    const variant = readFileSync(join(work, 'report', 'tiktok-hook-b-2.html'), 'utf8');
    expect(variant).toContain('Đừng &lt;b&gt;hỏi&lt;/b&gt; AI như vậy');
    expect(variant).not.toContain('<b>hỏi</b>');
    const index = readFileSync(join(work, 'report', 'index.html'), 'utf8');
    // sorted by the index: the main cut first
    expect(index.indexOf('tiktok-muse-1.html')).toBeLessThan(index.indexOf('tiktok-hook-b-2.html'));
    expect(JSON.parse(readFileSync(join(work, 'report', 'report.json'), 'utf8')).posts).toHaveLength(2);
  });

  it('a chart of one reading draws a dot and no line; no reading draws no chart', () => {
    expect(viewsChart([{ at: after(0, 5), views: 12, source: 'manual', day: 0 }], POSTED_AT)).not.toContain('<path');
    expect(viewsChart([], POSTED_AT)).toContain('Chưa có lần đọc số');
  });

  it('says what is missing: the reference, the follower count', () => {
    const { work } = postedWork([{ id: 'a' }]);
    addManual(work, 'a', { views: 100, at: after(1) });
    const r = buildReport(work, new Date(after(1, 1)));
    expect(r.notes.join('\n')).toMatch(/rk metrics ref[\s\S]*--followers/);
    expect(writeReport(work, { post: 'nope' }).error).toContain('a');
  });
});

describe('the commands', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    const value: Io = { out: (s) => out.push(s), err: (s) => err.push(s), env: {}, run: () => Promise.reject(new Error('popost is not needed')), nodeVersion: 'v22.22.2' };
    return { value, out, err };
  };

  it('rk metrics ref / add / link / list / fetch and rk report, from the command line', async () => {
    const { work } = postedWork([{ id: 'tiktok-a-1' }]);
    const a = io();
    expect(await main(['metrics', 'ref', '--views', '1.200.000', '--followers', '300,000', '--dir', work], a.value)).toBe(0);
    expect(await main(['metrics', 'add', 'tiktok-a-1', '--views', '6.000', '--followers', '1000', '--avg-watch', '9,5', '--dir', work], a.value)).toBe(0);
    expect(await main(['metrics', 'add', 'tiktok-a-1', '--views', 'nhiều', '--dir', work], a.value)).toBe(2);
    expect(a.err.join('')).toContain('--views nhiều');
    expect(await main(['metrics', 'link', 'tiktok-a-1', 'https://www.tiktok.com/@ten/video/7300000000000000001', '--dir', work], a.value)).toBe(0);
    const list = io();
    expect(await main(['metrics', '--dir', work], list.value)).toBe(0);
    expect(list.out.join('')).toMatch(/video mẫu: 1\.200\.000 lượt xem[\s\S]*tiktok-a-1 {2}ngày \d+ {2}6\.000 xem/);
    const fetch = io();
    expect(await main(['metrics', 'fetch', '--dir', work], fetch.value)).toBe(0);
    expect(fetch.out.join('')).toContain('POST /v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count {"filters":{"video_ids":["7300000000000000001"]}}');
    const live = io();
    live.value = { ...live.value, env: { RK_TIKTOK_TOKEN_FILE: join(work, 'none.json'), RK_IG_TOKEN_FILE: join(work, 'none.json'), RK_YT_TOKEN_FILE: join(work, 'none.json') } };
    // a platform without a token is skipped with a note, the others are still read
    expect(await main(['metrics', 'fetch', '--live', '--dir', work], live.value)).toBe(0);
    expect(live.out.join('')).toMatch(/tiktok: chưa có token TikTok: đặt RK_TIKTOK_ACCESS_TOKEN[\s\S]*bỏ qua tiktok-a-1/);
    const rep = io();
    expect(await main(['report', work], rep.value)).toBe(0);
    expect(rep.out.join('')).toContain(join(work, 'report', 'index.html'));
    expect(existsSync(join(work, 'report', 'tiktok-a-1.html'))).toBe(true);
    expect(readFileSync(join(work, 'report', 'tiktok-a-1.html'), 'utf8')).toContain('9,5 giây');
  });
});
