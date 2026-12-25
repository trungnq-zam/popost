import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, type Io } from '../src/main';
import { addSources, growth, isoWeek, normalizeUrl, parseCount, parseCsv, platformOf, radarCards, readRadar, score, top, topHtml, weekOf, writeRadar, type RadarItem } from '../src/radar';

describe('reading the sources', () => {
  it('CSV with quotes, doubled quotes, semicolons and a byte-order mark', () => {
    expect(parseCsv('﻿url,title\r\nhttps://a,"Hỏi AI, đúng ""cách"""\n\nhttps://b;x\n')).toEqual([['url', 'title'], ['https://a', 'Hỏi AI, đúng "cách"'], ['https://b', 'x']]);
  });

  it('counts as tools write them', () => {
    expect([parseCount('1234567'), parseCount('1.234.567'), parseCount('1,234,567'), parseCount('12.3K'), parseCount('1,2M'), parseCount('3b'), parseCount(''), parseCount('n/a')]).toEqual([1234567, 1234567, 1234567, 12300, 1200000, 3e9, undefined, undefined]);
  });

  it('names a video by its address, and knows the platform', () => {
    expect(normalizeUrl('https://www.TikTok.com/@a/video/123/?is_from_webapp=1')).toBe('https://tiktok.com/@a/video/123');
    expect(normalizeUrl('https://m.youtube.com/watch?v=abc&t=4')).toBe('https://youtube.com/watch?v=abc');
    expect([platformOf('https://vm.tiktok.com/x'), platformOf('https://youtu.be/x'), platformOf('https://www.instagram.com/reel/x'), platformOf('https://example.com')]).toEqual(['tiktok', 'youtube', 'instagram', undefined]);
  });

  it('adds a CSV (headers in Vietnamese too), a list of links and a PostBundle; a second reading gives the growth', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-radar-'));
    const src = mkdtempSync(join(tmpdir(), 'rk-radar-src-'));
    writeFileSync(join(src, 'week.csv'), 'Liên kết,Ngách,Lượt xem,Followers,Likes,Tiêu đề,Ngày đăng,Ngày đo\nhttps://www.tiktok.com/@a/video/1,ai,120K,10000,9000,Mẹo AI,2026-12-21T08:00:00Z,2026-12-22T08:00:00Z\nhttps://www.tiktok.com/@b/video/2,ai,"1,5M",500000,,Hỏi AI sai?,2026-12-22,2026-12-22T08:00:00Z\nkhông phải link,ai,1,1,,,,\n');
    writeFileSync(join(src, 'links.txt'), 'https://www.instagram.com/reel/XYZ/\n\n# a note\n');
    const bundle = join(src, 'p1');
    mkdirSync(bundle);
    writeFileSync(join(bundle, 'postbundle.json'), JSON.stringify({ schema: 'postbundle.v1', platform: 'tiktok', sourceURL: 'https://www.tiktok.com/@c/video/3', title: 'Đừng hỏi AI như vậy', author: { handle: '@c' }, stats: { views: 40000, likes: 3000 }, publishedAt: '2026-12-23T01:00:00Z', resources: [{ id: 'video', kind: 'video', path: 'video.mp4' }] }));
    const r = addSources(dir, [join(src, 'week.csv'), join(src, 'links.txt'), src], { niche: 'ai', followers: 2000, now: new Date('2026-12-24T00:00:00Z') });
    expect(r).toEqual({ added: 4, measured: 3, waiting: 1, problems: ['week.csv dòng 4: url không hợp lệ'] });
    const items = Object.values(readRadar(dir).items);
    const a = items.find((i) => i.title === 'Mẹo AI') as RadarItem;
    expect(a).toMatchObject({ niche: 'ai', platform: 'tiktok', publishedAt: '2026-12-21T08:00:00.000Z', measures: [{ at: '2026-12-22T08:00:00.000Z', views: 120000, followers: 10000, likes: 9000, source: 'csv' }] });
    const c = items.find((i) => i.author === '@c') as RadarItem;
    expect(c).toMatchObject({ video: join(bundle, 'video.mp4'), measures: [{ views: 40000, followers: 2000, likes: 3000, source: 'bundle' }] });
    // a second reading of the same video: one item, two readings, the growth a day
    writeFileSync(join(src, 'later.csv'), 'url,views,followers,measured_at\nhttps://tiktok.com/@a/video/1?lang=vi,180000,10000,2026-12-23T20:00:00Z\n');
    addSources(dir, [join(src, 'later.csv')]);
    const again = Object.values(readRadar(dir).items).find((i) => i.title === 'Mẹo AI') as RadarItem;
    expect(again.measures.length).toBe(2);
    expect(again.niche).toBe('ai');
    expect(growth(again)).toBeCloseTo(40000, 0); // 60,000 more in 36 hours
    expect(score(again)).toBe(18);
  });
});

describe('the weekly top', () => {
  it('ISO weeks', () => {
    expect(isoWeek('2026-W52')).toEqual({ from: new Date('2026-12-21T00:00:00Z'), to: new Date('2026-12-28T00:00:00Z') });
    expect(weekOf(new Date('2026-12-25T12:00:00Z'))).toBe('2026-W52');
    expect(weekOf(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeek('52')).toBeUndefined();
  });

  const store = () => {
    const m = (views: number, followers?: number) => [{ at: '2026-12-23T00:00:00.000Z', views, ...(followers ? { followers } : {}), source: 'csv' as const }];
    const items: RadarItem[] = [
      { id: 'a', niche: 'ai', title: 'Mẹo AI', publishedAt: '2026-12-22T00:00:00.000Z', firstSeen: '', measures: m(120000, 10000) },
      { id: 'b', niche: 'ai', title: 'Hỏi AI sai?', publishedAt: '2026-12-22T00:00:00.000Z', firstSeen: '', measures: m(1500000, 500000) },
      { id: 'c', niche: 'ai', title: 'không có follower', publishedAt: '2026-12-24T00:00:00.000Z', firstSeen: '', measures: m(900000) },
      { id: 'd', niche: 'ai', title: 'tuần trước', publishedAt: '2026-12-10T00:00:00.000Z', firstSeen: '', measures: m(5000000, 1000) },
      { id: 'e', niche: 'nấu ăn', title: 'Mì', url: 'javascript:alert(1)', firstSeen: '', measures: m(3000, 100) },
      { id: 'f', niche: 'ai', title: 'chờ số', firstSeen: '', measures: [] },
    ];
    return { items: Object.fromEntries(items.map((i) => [i.id, i])) };
  };

  it('ranks each niche of the week by views ÷ followers; videos without followers after, by views; the limit holds', () => {
    const t = top(store(), { week: '2026-W52' });
    expect(t.niches.map((n) => n.niche)).toEqual(['ai', 'nấu ăn']);
    const ai = t.niches[0];
    expect(ai?.ranked.map((r) => [r.rank, r.item.id, r.score])).toEqual([[1, 'a', 12], [2, 'b', 3], [3, 'c', undefined]]);
    expect(ai?.unscored).toBe(1);
    expect(t.waiting).toBe(1);
    expect(top(store(), { week: '2026-W52', niche: 'ai', limit: 1 }).niches[0]?.ranked.map((r) => r.item.id)).toEqual(['a']);
    expect(top(store(), { week: '2026-W50' }).niches[0]?.ranked.map((r) => r.item.id)).toEqual(['d']);
  });

  it('the page links only web addresses and escapes titles', () => {
    const html = topHtml(top(store(), { week: '2026-W52' }), '/r');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('<strong>12×</strong>');
    expect(html).toContain('1 video chưa có số follower');
  });

  it('cards only for top videos with a local copy and no card yet; a reading that fails is reported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-radar-cards-'));
    const s = store();
    writeFileSync(join(dir, 'v.mp4'), 'not a video');
    (s.items.a as RadarItem).video = join(dir, 'v.mp4');
    (s.items.b as RadarItem).video = join(dir, 'v.mp4');
    (s.items.b as RadarItem).card = { dir: join(dir, 'cards', 'b'), shots: 3, difficulty: 'dễ' };
    writeRadar(dir, s);
    const calls: string[][] = [];
    const run = async (args: readonly string[]) => {
      calls.push([...args]);
      return { code: 1, stdout: '', stderr: 'describe failed' };
    };
    const r = await radarCards(run, {}, dir, { week: '2026-W52' });
    expect(r.failed.map((f) => f.id)).toEqual(['a']);
    expect(r.made).toEqual([]);
    expect(r.noVideo).toBe(2);
    expect(calls[0]?.slice(0, 2)).toEqual(['video', 'describe']);
  });

  it('from the command line: add, top writes the page and the JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-radar-cli-'));
    writeFileSync(join(dir, 'in.csv'), 'url,niche,views,followers,published_at\nhttps://www.tiktok.com/@a/video/1,ai,120000,10000,2026-12-22T00:00:00Z\n');
    const out: string[] = [];
    const io: Io = { out: (s) => out.push(s), err: (s) => out.push(s), env: {}, run: () => Promise.reject(new Error('no popost')), nodeVersion: 'v22.22.2' };
    expect(await main(['radar', 'add', join(dir, 'in.csv'), '--dir', join(dir, 'r')], io)).toBe(0);
    expect(await main(['radar', 'top', '--week', '2026-W52', '--dir', join(dir, 'r')], io)).toBe(0);
    expect(out.join('')).toMatch(/ai:\n\s+1\.\s+12×\s+120\.000 xem/);
    expect(JSON.parse(readFileSync(join(dir, 'r', 'top-2026-W52.json'), 'utf8')).niches[0].ranked[0].score).toBe(12);
    expect(readFileSync(join(dir, 'r', 'top-2026-W52.html'), 'utf8')).toContain('Radar xu hướng');
    expect(await main(['radar', 'top', '--week', '52', '--dir', join(dir, 'r')], io)).toBe(2);
  });
});
