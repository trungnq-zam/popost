import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../src/adapters';
import { collect, newBatch, prepare, readBatch, runBatch, spentOf, summaryText, writeBatch, type Batch } from '../src/batch';
import { addFormat } from '../src/format';
import { main, type Io } from '../src/main';
import { runPopost, type Runner, type RunResult } from '../src/popost';
import { addSources } from '../src/radar';
import { hasMediaTools, hasPopost } from './helpers';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

/** A folder of n stand-in reference videos (their bytes are never read: the items come with a finished plan). */
const videos = (n: number): string => {
  const d = tmp('rk-batch-src-');
  for (let i = 1; i <= n; i++) writeFileSync(join(d, `ref-${String(i).padStart(2, '0')}.mp4`), `video ${i}`);
  return d;
};

/** Puts in an item's folder what the agent leaves after rk plan: template, plan, fill, the capture, the clip prompts. */
const finishItem = (work: string, opts: { clips?: number } = {}) => {
  mkdirSync(join(work, 'template'), { recursive: true });
  mkdirSync(join(work, 'project/assets'), { recursive: true });
  writeFileSync(join(work, 'template/template.json'), JSON.stringify({ canvas: { width: 1080, height: 1920, fps: 30 }, shots: [{ frames: 60 }, { frames: 60 }] }));
  const clips = opts.clips ?? 1;
  writeFileSync(join(work, 'plan.json'), JSON.stringify({ clipFiles: clips ? [{ file: 'assets/clip-01.mp4', shots: [0], shown: 2, seconds: 4 }] : [] }));
  writeFileSync(join(work, 'fill.json'), JSON.stringify({ shots: [{ footage: 'assets/clip-01.mp4', in: 0 }, { footage: 'assets/capture-02.mp4', in: 0 }], captions: ['một', 'hai'] }));
  writeFileSync(join(work, 'project/assets/capture-02.mp4'), 'a real capture');
  if (!clips) writeFileSync(join(work, 'project/assets/clip-01.mp4'), 'footage of the user');
  writeFileSync(join(work, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: `a cup on a desk, ${basename(work)}`, seconds: 4, aspect: '9:16' }]));
};

interface Fake {
  readonly run: Runner;
  /** every clip the stand-in platform charged for, by project */
  readonly ledger: { project: string; credits: number }[];
  readonly calls: string[];
  /** make the platform die (throw) when it is sent the clips of this project (or, crashAt 'confirm', when its yes is recorded) */
  crashOn?: string;
  crashAt?: 'confirm' | 'send';
}

/**
 * A stand-in for popost and its platform: each project's clip costs `price`, is paid when sent (exit 4, pending), and
 * comes back on the next call (exit 0, nothing charged again); a price above --max-credits is refused (exit 3).
 */
const platform = (o: { price?: number; balance?: number | null } = {}): Fake => {
  const price = o.price ?? 10;
  const sent = new Set<string>();
  const confirmed = new Set<string>();
  const fake: Fake = {
    ledger: [],
    calls: [],
    run: async (args) => {
      fake.calls.push(args.join(' '));
      const ok = (json: unknown = { ok: true }, code = 0): RunResult => ({ code, stdout: '', stderr: '', json });
      if (args[0] === 'account') return ok(o.balance === null ? {} : { credits: { balance: o.balance ?? 1000 } });
      const [, sub] = args;
      if (sub === 'materials') {
        const project = args[args.indexOf('--out') + 1] as string;
        if (args.includes('--check')) return ok();
        const max = Number(args[args.indexOf('--max-credits') + 1]);
        if (sent.has(project)) {
          writeFileSync(join(project, 'assets/clip-01.mp4'), 'made');
          return ok({ ok: true, chargedCredits: 0 });
        }
        if (!confirmed.has(project)) return ok({ ok: false, confirm: { reason: 'inputs' } }, 3);
        if (price > max) return ok({ ok: false, confirm: { credits: price } }, 3);
        fake.ledger.push({ project, credits: price });
        sent.add(project);
        if (fake.crashOn && (fake.crashAt ?? 'send') === 'send' && project.includes(fake.crashOn)) throw new Error('the laptop was closed');
        return ok({ pending: [{ file: 'assets/clip-01.mp4' }], chargedCredits: price }, 4);
      }
      if (sub === 'inputs' && args[2] === 'show') {
        const project = args[3] as string;
        const dir = join(project, 'production/inputs');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'summary.json'), JSON.stringify({ totals: { credits: price, unpriced: 0 }, sheets: ['production/inputs/input-sheet.jpg'] }));
        writeFileSync(join(dir, 'summary.md'), `# Inputs to confirm\n\nclip-01: 4 s, ${price} credits`);
        return ok({}, 3);
      }
      if (sub === 'inputs' && args[2] === 'confirm') {
        if (fake.crashOn && fake.crashAt === 'confirm' && args[3]?.includes(fake.crashOn)) throw new Error('the laptop was closed');
        confirmed.add(args[3] as string);
        return ok();
      }
      if (sub === 'preflight') return ok({ ok: true });
      if (sub === 'render') {
        writeFileSync(args[args.indexOf('--out') + 1] as string, 'mp4');
        return ok({ ok: true });
      }
      return ok();
    },
  };
  return fake;
};

/** A batch of n items from stand-in videos, each with its plan finished, as rk batch new and the agent leave it. */
const readyBatch = (n: number, o: { clips?: number } = {}): string => {
  const dir = tmp('rk-batch-');
  const r = newBatch(dir, { from: [videos(n)], tier: 'budget' });
  expect(r.added).toHaveLength(n);
  const b = readBatch(dir) as Batch;
  for (const i of b.items) finishItem(join(dir, i.dir), o);
  return dir;
};

const clock = () => {
  let t = Date.parse('2026-12-25T22:00:00Z');
  return { now: () => new Date(t), sleep: async (ms: number) => void (t += ms) };
};

describe('what goes into a batch', () => {
  it('takes the top videos of a radar that have a copy here, and says which need their video first', () => {
    const radar = tmp('rk-batch-radar-');
    const src = videos(2);
    for (const [i, views, followers] of [[1, 900_000, 10_000], [2, 50_000, 10_000]] as const) {
      const bundle = join(radar, `b${i}`, 'postbundle.json');
      mkdirSync(join(radar, `b${i}`), { recursive: true });
      writeFileSync(bundle, JSON.stringify({ platform: 'tiktok', sourceURL: `https://www.tiktok.com/@a/video/${i}`, title: `Video ${i}`, stats: { views }, resources: [{ kind: 'video', path: join(src, `ref-0${i}.mp4`) }] }));
      addSources(radar, [bundle], { followers, niche: 'app', now: new Date() });
    }
    const csv = join(radar, 'more.csv');
    writeFileSync(csv, 'url,views,followers\nhttps://www.tiktok.com/@b/video/9,5000000,1000\n');
    addSources(radar, [csv], { niche: 'app', now: new Date() });
    const c = collect(radar);
    expect(c.sources.map((s) => (s.kind === 'video' ? s.title : ''))).toEqual(['Video 1', 'Video 2']);
    expect(c.skipped).toHaveLength(1);
    expect(c.skipped[0]).toContain('chưa có file video');
  });

  it('reads a list (paths; links need their video), a folder, and a single video', () => {
    const src = videos(3);
    const list = join(src, 'list.txt');
    writeFileSync(list, `# picks\n${join(src, 'ref-01.mp4')}\nhttps://www.tiktok.com/@a/video/1\n${join(src, 'notes.md')}\n`);
    const fromList = collect(list);
    expect(fromList.sources).toHaveLength(1);
    expect(fromList.skipped).toHaveLength(2);
    expect(collect(src).sources).toHaveLength(3);
    expect(collect(join(src, 'ref-02.mp4')).sources).toHaveLength(1);
    expect(collect(join(src, 'missing.mp4')).skipped[0]).toContain('không có');
  });

  it('numbers the items, keeps each reference once, honours the limit, and adds remakes of a format', async () => {
    const dir = tmp('rk-batch-');
    const src = videos(4);
    expect(newBatch(dir, { from: [src], limit: 3 }).added).toEqual(['01-ref-01', '02-ref-02', '03-ref-03']);
    const again = newBatch(dir, { from: [src] });
    expect(again.added).toEqual(['04-ref-04']);
    expect(again.skipped.filter((s) => s.includes('đã có trong lô'))).toHaveLength(3);
    expect(newBatch(dir, { format: 'f-none', count: 2, lib: tmp('rk-lib-') }).error).toContain('không có định dạng');

    const lib = tmp('rk-lib-');
    const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');
    const noRun: Runner = async () => ({ code: 1, stdout: '', stderr: '', json: undefined });
    const added = await addFormat(noRun, {}, lib, demo, { name: 'demo' });
    const f = newBatch(dir, { format: added.group?.id as string, count: 2, lib, tier: 'free' });
    expect(f.added).toEqual([`05-${added.group?.id}`, `06-${added.group?.id}`]);
    const b = readBatch(dir) as Batch;
    expect(b.lib).toBe(lib);
    expect(b.items.at(-1)).toMatchObject({ source: { kind: 'format' }, tier: 'free', stage: 'reading', dir: join('items', `06-${added.group?.id}`) });
  });
});

describe('rk batch prepare: the free steps and the one message', () => {
  it('prices every finished item, writes summary.md with each item and the total, and spends nothing', async () => {
    const dir = readyBatch(3);
    const fake = platform({ price: 12.5, balance: 30 });
    const r = await prepare(fake.run, {}, dir);
    if ('error' in r) throw new Error(r.error);
    expect(r).toMatchObject({ priced: 3, total: 37.5, agent: 0 });
    expect(r.batch.items.every((i) => i.stage === 'priced' && i.credits === 12.5 && i.shown)).toBe(true);
    const summary = readFileSync(r.summary, 'utf8');
    expect(summary).toContain('# Lô');
    expect(summary).toContain('3 video chờ duyệt, 37.5 credits');
    expect(summary).toContain('thiếu 7.5 cho cả lô');
    expect(summary).toContain('## 01-ref-01');
    expect(summary).toContain('clip-01: 4 s, 12.5 credits');
    expect(summary).toContain('--confirm --budget 37.5');
    expect(fake.calls.some((c) => c.includes('--confirm'))).toBe(false);
    expect(fake.ledger).toEqual([]);
    expect(existsSync(r.page)).toBe(true);
  });

  it('stops each item where the agent has to write: the fill, the clip prompts', async () => {
    const dir = readyBatch(2);
    const b = readBatch(dir) as Batch;
    const [a, c] = b.items.map((i) => join(dir, i.dir)) as [string, string];
    writeFileSync(join(a, 'fill.json'), JSON.stringify({ shots: [], captions: ['TODO 1'] }));
    const { rmSync } = await import('node:fs');
    rmSync(join(c, 'requests.json'));
    const r = await prepare(platform().run, {}, dir);
    if ('error' in r) throw new Error(r.error);
    expect(r.batch.items.map((i) => i.stage)).toEqual(['fill', 'requests']);
    expect(r.batch.items[0]?.left).toEqual(['fill.json captions[0]: TODO 1']);
    expect(existsSync(join(c, 'requests.draft.json'))).toBe(true);
    expect(r).toMatchObject({ agent: 2, priced: 0 });
  });

  it('marks an item that has nothing to pay for as ready, at 0 credits', async () => {
    const dir = readyBatch(1, { clips: 0 });
    const r = await prepare(platform().run, {}, dir);
    if ('error' in r) throw new Error(r.error);
    expect(r.batch.items[0]).toMatchObject({ stage: 'ready', credits: 0 });
  });
});

describe('rk batch run: one approval, one budget, overnight', () => {
  it('10 videos: starts them in order while they fit the cap, picks up the clips, never charges twice', async () => {
    const dir = readyBatch(10);
    const fake = platform({ price: 10 });
    await prepare(fake.run, {}, dir);
    const t = clock();

    // without --confirm: the plan of the run, nothing sent
    const dry = await runBatch(fake.run, {}, dir, { agreed: 'Đồng ý cả lô, tối đa 75 credits', budget: 75, ...t });
    expect(dry.plan?.filter((p) => p.fits).map((p) => p.id)).toHaveLength(7);
    expect(fake.ledger).toEqual([]);
    const approved = readBatch(dir) as Batch;
    expect(approved.approvals).toHaveLength(1);
    expect(approved.approvals[0]).toMatchObject({ words: 'Đồng ý cả lô, tối đa 75 credits', total: 100 });

    const r = await runBatch(fake.run, {}, dir, { confirm: true, budget: 75, every: 60, hours: 8, ...t });
    expect(r.started).toHaveLength(7);
    expect(r.rendered).toHaveLength(7);
    expect(r.overBudget).toEqual(['08-ref-08', '09-ref-09', '10-ref-10']);
    expect(r.spent).toBe(70);
    expect(fake.ledger.reduce((n, l) => n + l.credits, 0)).toBe(70);
    expect(new Set(fake.ledger.map((l) => l.project)).size).toBe(fake.ledger.length);
    expect(r.code).toBe(1);
    // the user's words went to popost for each paid item, and each item was made within what it was approved for
    expect(fake.calls.filter((c) => c.startsWith('video inputs confirm')).every((c) => c.includes('--quote Đồng ý cả lô, tối đa 75 credits'))).toBe(true);
    expect(fake.calls.filter((c) => c.includes('--confirm --max-credits')).every((c) => /--max-credits (10|0) --no-wait/.test(c))).toBe(true);

    // a second run: what is done stays done, nothing new fits, nothing is charged again
    const again = await runBatch(fake.run, {}, dir, { confirm: true, budget: 75, ...t });
    expect(again.started).toEqual([]);
    expect(fake.ledger).toHaveLength(7);
    expect(again.spent).toBe(70);

    // the user raises the cap: the rest goes
    const more = await runBatch(fake.run, {}, dir, { confirm: true, budget: 100, ...t });
    expect(more.rendered).toHaveLength(10);
    expect(more).toMatchObject({ code: 0, spent: 100 });
    expect(fake.ledger).toHaveLength(10);
    expect(readFileSync(join(dir, 'batch.html'), 'utf8')).toContain('đã tiêu 100 / trần 100 credits');
  });

  it('a run cut off while spending: the next run picks the clips up first, charges nothing again, and counts the item in full', async () => {
    const dir = readyBatch(3);
    const fake = platform({ price: 10 });
    await prepare(fake.run, {}, dir);
    const t = clock();
    fake.crashOn = '02-ref-02';
    await expect(runBatch(fake.run, {}, dir, { agreed: 'ok', confirm: true, budget: 30, ...t })).rejects.toThrow('the laptop was closed');
    const cut = readBatch(dir) as Batch;
    expect(cut.items.map((i) => i.stage)).toEqual(['pending', 'running', 'priced']);
    expect(spentOf(cut)).toBe(20);
    fake.crashOn = undefined;
    const mark = fake.calls.length;
    const r = await runBatch(fake.run, {}, dir, { confirm: true, budget: 30, ...t });
    expect(r.rendered).toHaveLength(3);
    expect(fake.ledger).toHaveLength(3);
    expect(r.spent).toBe(30);
    const b = readBatch(dir) as Batch;
    expect(b.items[1]).toMatchObject({ uncertain: true, charged: 0 });
    // the pick-up came before any new item was sent
    const second = fake.calls.slice(mark);
    const firstSend = second.findIndex((c) => c.includes('03-ref-03') && c.includes('--confirm --max-credits'));
    const pickUp = second.findIndex((c) => c.includes('02-ref-02') && c.includes('--confirm --max-credits 10 --no-wait'));
    expect(pickUp).toBeGreaterThan(-1);
    expect(pickUp).toBeLessThan(firstSend);
  });

  it('a run cut off before popost recorded the yes: the next run gives it the same yes, then makes it', async () => {
    const dir = readyBatch(2);
    const fake = platform({ price: 10 });
    await prepare(fake.run, {}, dir);
    fake.crashOn = '01-ref-01';
    fake.crashAt = 'confirm';
    await expect(runBatch(fake.run, {}, dir, { agreed: 'Đồng ý hai video', confirm: true, budget: 20, ...clock() })).rejects.toThrow('the laptop was closed');
    expect((readBatch(dir) as Batch).items[0]?.stage).toBe('running');
    expect(fake.ledger).toEqual([]);
    fake.crashOn = undefined;
    const mark = fake.calls.length;
    const r = await runBatch(fake.run, {}, dir, { confirm: true, budget: 20, ...clock() });
    expect(r.rendered).toEqual(['01-ref-01', '02-ref-02']);
    expect(fake.calls.slice(mark).find((c) => c.startsWith('video inputs confirm') && c.includes('01-ref-01'))).toContain('--quote Đồng ý hai video');
    expect(fake.ledger).toHaveLength(2);
    // counted in full for the cut-off item: it may have spent before the cut
    expect(r.spent).toBe(20);
  });

  it('a cut-off item whose inputs changed meanwhile is not started again', async () => {
    const dir = readyBatch(1);
    const fake = platform({ price: 10 });
    await prepare(fake.run, {}, dir);
    fake.crashOn = '01-ref-01';
    fake.crashAt = 'confirm';
    await expect(runBatch(fake.run, {}, dir, { agreed: 'ok', confirm: true, budget: 10, ...clock() })).rejects.toThrow();
    fake.crashOn = undefined;
    writeFileSync(join(dir, (readBatch(dir) as Batch).items[0]!.dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'another product' }]));
    const r = await runBatch(fake.run, {}, dir, { confirm: true, budget: 10, ...clock() });
    expect(r.failed).toEqual(['01-ref-01']);
    expect(fake.ledger).toEqual([]);
  });

  it('the balance lowers the cap; an item changed after the yes is not started; a price above the approval is refused', async () => {
    const dir = readyBatch(3);
    const fake = platform({ price: 10, balance: 15 });
    await prepare(fake.run, {}, dir);
    await runBatch(fake.run, {}, dir, { agreed: 'ok', ...clock() });
    const b = readBatch(dir) as Batch;
    writeFileSync(join(dir, b.items[1]!.dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'something else' }]));
    const r = await runBatch(fake.run, {}, dir, { confirm: true, budget: 100, ...clock() });
    expect(r.rendered).toEqual(['01-ref-01']);
    expect(r.failed).toEqual(['02-ref-02']);
    expect(r.overBudget).toEqual(['03-ref-03']);
    expect((readBatch(dir) as Batch).items[1]?.note).toContain('đổi sau khi duyệt');
    expect(fake.ledger).toHaveLength(1);

    // a price that went up after the yes: popost refuses it within the approved credits
    const dear = readyBatch(1);
    const cheap = platform({ price: 5 });
    await prepare(cheap.run, {}, dear);
    await runBatch(cheap.run, {}, dear, { agreed: 'ok', ...clock() });
    const pricier = platform({ price: 8 });
    const refused = await runBatch(pricier.run, {}, dear, { confirm: true, budget: 50, ...clock() });
    expect(refused.failed).toEqual(['01-ref-01']);
    expect(pricier.ledger).toEqual([]);
  });

  it('refuses a run without a budget, an empty yes, and a yes with nothing to approve; a free item renders at 0', async () => {
    const dir = readyBatch(1, { clips: 0 });
    const fake = platform();
    await prepare(fake.run, {}, dir);
    expect((await runBatch(fake.run, {}, dir, { confirm: true })).code).toBe(2);
    expect((await runBatch(fake.run, {}, dir, { agreed: '  ' })).code).toBe(2);
    const r = await runBatch(fake.run, {}, dir, { agreed: 'ok', confirm: true, budget: 0, ...clock() });
    expect(r).toMatchObject({ code: 0, rendered: ['01-ref-01'], spent: 0 });
    expect(fake.calls.some((c) => c.includes('materials') && c.includes('--confirm'))).toBe(false);
    expect((await runBatch(fake.run, {}, dir, { agreed: 'again' })).error).toContain('không có video nào chờ duyệt');
  });

  it('one command at a time on a batch: a live run holds it, a lock left by a gone process is taken over', async () => {
    const dir = readyBatch(1);
    const fake = platform();
    // the process that started this test is alive: its pid holds the batch
    writeFileSync(join(dir, 'batch.lock'), String(process.ppid));
    expect((await runBatch(fake.run, {}, dir, { agreed: 'ok', confirm: true, budget: 10, ...clock() })).error).toContain(`pid ${process.ppid}`);
    expect(await prepare(fake.run, {}, dir)).toMatchObject({ error: expect.stringContaining('đang được một lệnh khác chạy') });
    expect(newBatch(dir, { from: [videos(1)] }).error).toContain('đang được một lệnh khác chạy');
    expect(fake.ledger).toEqual([]);
    // a pid no process has
    writeFileSync(join(dir, 'batch.lock'), '2147483646');
    const r = await prepare(fake.run, {}, dir);
    expect('error' in r).toBe(false);
    expect(existsSync(join(dir, 'batch.lock'))).toBe(false);
  });

  it('waits for the clips until the time is up, then leaves them for the next run', async () => {
    const dir = readyBatch(1);
    const fake = platform();
    // the platform never finishes
    const slow: Runner = async (args, o) => (args[1] === 'materials' && args.includes('--confirm') && fake.ledger.length ? { code: 4, stdout: '', stderr: '', json: { pending: [{ file: 'assets/clip-01.mp4' }], chargedCredits: 0 } } : fake.run(args, o));
    await prepare(slow, {}, dir);
    const r = await runBatch(slow, {}, dir, { agreed: 'ok', confirm: true, budget: 10, every: 600, hours: 1, ...clock() });
    expect(r).toMatchObject({ code: 4, pending: ['01-ref-01'], spent: 10 });
    expect(fake.ledger).toHaveLength(1);
  });

  it('writes the summary only for what still needs a yes', () => {
    const b: Batch = { version: 1, name: 'x', created: '', tier: 'budget', items: [{ id: '01-a', source: { kind: 'format', format: 'f-1' }, dir: 'items/01-a', tier: 'budget', stage: 'priced', credits: 4, shown: 'h', approved: { credits: 4, shown: 'h', at: '' }, history: [] }], approvals: [] };
    expect(summaryText('/b', b, null)).toContain('Chưa có video nào sẵn sàng để duyệt');
    writeBatch(tmp('rk-batch-'), b);
  });
});

describe('rk batch on the command line', () => {
  const io = (run: Runner) => {
    const out: string[] = [];
    const err: string[] = [];
    const v: Io = { out: (s) => out.push(s), err: (s) => err.push(s), env: {}, run, nodeVersion: 'v22.12.0' };
    return { v, out, err };
  };

  it('new, prepare (exit 3: waiting for the yes), run without --confirm, status; usage errors exit 2', async () => {
    const dir = tmp('rk-batch-cli-');
    const fake = platform({ price: 3 });
    const a = io(fake.run);
    expect(await main(['batch', 'new', dir, videos(2)], a.v)).toBe(0);
    expect(a.out.join('')).toContain('thêm 2 video');
    for (const i of (readBatch(dir) as Batch).items) finishItem(join(dir, i.dir));
    const p = io(fake.run);
    expect(await main(['batch', 'prepare', dir], p.v)).toBe(3);
    expect(p.out.join('')).toContain('2 chờ duyệt (6 credits)');
    const dry = io(fake.run);
    expect(await main(['batch', 'run', dir, '--agreed', 'ok', '--budget', '3'], dry.v)).toBe(0);
    expect(dry.out.join('')).toContain('không vừa trần');
    expect(fake.ledger).toEqual([]);
    const s = io(fake.run);
    expect(await main(['batch', 'status', dir], s.v)).toBe(0);
    expect(s.out.join('')).toContain('đã duyệt, chờ chạy');
    const e = io(fake.run);
    expect(await main(['batch'], e.v)).toBe(2);
    expect(await main(['batch', 'run'], e.v)).toBe(2);
    expect(await main(['batch', 'run', dir, '--confirm', '--budget', 'lots'], e.v)).toBe(2);
    expect(await main(['batch', 'new', dir, '--tier', 'gold'], e.v)).toBe(2);
    expect(await main(['batch', 'run', dir, '--confirm'], e.v)).toBe(2);
  });
});

const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');
const fakeGen = `node ${join(packageRoot(), 'adapters/gen-fake/gen-fake.mjs')}`;

describe.skipIf(!hasPopost() || !existsSync(demo) || !hasMediaTools())('rk batch with popost on the demo template (stand-in generator with a price)', () => {
  it('two remakes of a format: prepare, the agent writes, one yes, the run within the cap', async () => {
    const lib = tmp('rk-batch-lib-');
    const added = await addFormat(runPopost, process.env, lib, demo, { name: 'demo' });
    expect(added.ok).toBe(true);
    const dir = tmp('rk-batch-real-');
    const ledger = join(dir, 'ledger.jsonl');
    const env = { ...process.env, POPOST_GEN_CMD: fakeGen, RK_FAKE_CREDITS: '1.5', RK_FAKE_LEDGER: ledger };
    expect(newBatch(dir, { format: added.group?.id as string, count: 2, lib, tier: 'budget' }).added).toHaveLength(2);

    let r = await prepare(runPopost, env, dir);
    if ('error' in r) throw new Error(r.error);
    expect(r.batch.items.map((i) => i.stage)).toEqual(['fill', 'fill']);

    // the agent: captions, scenes, then the clip prompts, for each remake
    for (const [k, item] of r.batch.items.entries()) {
      const work = join(dir, item.dir);
      const fill = JSON.parse(readFileSync(join(work, 'fill.draft.json'), 'utf8')) as { shots: { scene?: string }[]; captions: string[]; note?: string };
      fill.captions = [`Sản phẩm ${k + 1}`, 'Chỉ cần ba bước', 'Bước một', 'Bước hai', 'Theo dõi để xem tiếp'];
      delete fill.note;
      writeFileSync(join(work, 'fill.json'), JSON.stringify(fill));
      for (const s of fill.shots) if (s.scene) writeFileSync(join(work, 'project', s.scene), `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:360px;height:640px;overflow:hidden;background:#${k ? '264653' : '6d597a'}}.c{position:absolute;left:40px;top:120px;width:280px;height:160px;background:#e9c46a}</style></head><body><div class="c"></div></body></html>`);
    }
    r = await prepare(runPopost, env, dir);
    if ('error' in r) throw new Error(r.error);
    expect(r.batch.items.map((i) => i.stage)).toEqual(['requests', 'requests']);
    for (const [k, item] of r.batch.items.entries()) {
      const work = join(dir, item.dir);
      const req = JSON.parse(readFileSync(join(work, 'requests.draft.json'), 'utf8')) as { prompt: string }[];
      for (const q of req) q.prompt = `Bàn tay đặt sản phẩm ${k + 1} lên bàn gỗ, ánh sáng buổi sáng`;
      writeFileSync(join(work, 'requests.json'), JSON.stringify(req));
    }
    r = await prepare(runPopost, env, dir, { lang: 'vi' });
    if ('error' in r) throw new Error(r.error);
    expect(r.batch.items.map((i) => i.stage)).toEqual(['priced', 'priced']);
    // a generator of the user's own is priced only once the inputs are confirmed: the user sets the most per video
    expect(r.batch.items.map((i) => [i.credits, i.unpriced])).toEqual([[0, 1], [0, 1]]);
    expect(readFileSync(r.summary, 'utf8')).toContain('--per-video');
    const seconds = (JSON.parse(readFileSync(join(dir, r.batch.items[0]!.dir, 'requests.json'), 'utf8')) as { seconds: number }[]).reduce((n, q) => n + q.seconds, 0);
    const each = Math.round(1.5 * seconds * 100) / 100;
    expect((await runBatch(runPopost, env, dir, { agreed: 'Đồng ý hai video' })).error).toContain('--per-video');
    await runBatch(runPopost, env, dir, { agreed: 'Đồng ý hai video, tối đa mỗi video ' + each, perVideo: each });
    // asking again shows the same thing: the yes still holds
    const again = await prepare(runPopost, env, dir, { lang: 'vi' });
    if ('error' in again) throw new Error(again.error);
    expect(again.priced).toBe(0);

    // a cap for one video only: one is made, the other waits, nothing is made twice
    const run1 = await runBatch(runPopost, env, dir, { confirm: true, budget: each, every: 1, hours: 1 });
    expect(run1.error).toBeUndefined();
    expect(run1.rendered).toHaveLength(1);
    expect(run1.overBudget).toHaveLength(1);
    const run2 = await runBatch(runPopost, env, dir, { confirm: true, budget: each * 2, every: 1, hours: 1 });
    expect(run2).toMatchObject({ code: 0, spent: each * 2 });
    expect(run2.rendered).toHaveLength(2);
    const lines = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { file: string; credits: number });
    expect(new Set(lines.map((l) => l.file)).size).toBe(lines.length);
    expect(lines.reduce((n, l) => n + l.credits, 0)).toBe(each * 2);
    for (const i of (readBatch(dir) as Batch).items) expect(existsSync(i.video as string)).toBe(true);
    cpSync(join(dir, 'batch.html'), join(dir, 'batch-copy.html'));
  }, 240_000);
});
