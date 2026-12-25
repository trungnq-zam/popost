import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../src/adapters';
import { animatic } from '../src/animatic';
import { aspectOf, draftRequests, make, setPlaceholdersAside } from '../src/make';
import { plan } from '../src/plan';
import { runPopost, type Runner, type RunResult } from '../src/popost';
import { readTemplate } from '../src/template';
import { hasMediaTools, hasPopost } from './helpers';

describe('requests and placeholders', () => {
  it('names the aspect of the canvas', () => {
    expect(aspectOf(1080, 1920)).toBe('9:16');
    expect(aspectOf(360, 640)).toBe('9:16');
    expect(aspectOf(1080, 1350)).toBe('4:5');
  });

  it('drafts one request per clip, numbering the shots of a clip that plays several', () => {
    const shots = [{}, {}, { elements: { layout: 'a tablet close-up', content: [{ kind: 'footage', look: 'macro, wood table', content: 'a stylus drags a booking', moves: 'stylus moves' }] } }, { elements: { layout: 'a tablet close-up' } }];
    const r = draftRequests([{ file: 'assets/clip-03.mp4', shots: [2, 3], shown: 3.1, seconds: 4 }], shots, { width: 1080, height: 1920 });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ file: 'assets/clip-03.mp4', seconds: 4, aspect: '9:16', note: 'reference shots 3, 4 (3.1 s shown)' });
    expect(r[0]?.prompt).toContain('Shot 1: TODO the new content of reference shot 3 [reference: a tablet close-up | macro, wood table; a stylus drags a booking; stylus moves]');
    expect(r[0]?.prompt).toContain('Shot 2: TODO');
  });

  it('sets aside only the placeholders that stand where a requested clip goes', () => {
    const project = mkdtempSync(join(tmpdir(), 'rk-aside-'));
    mkdirSync(join(project, '.rk'), { recursive: true });
    mkdirSync(join(project, 'assets'));
    writeFileSync(join(project, 'assets/clip-01.mp4'), 'placeholder');
    writeFileSync(join(project, 'assets/capture-02.mp4'), 'placeholder');
    writeFileSync(join(project, '.rk/placeholders.json'), JSON.stringify([{ file: 'assets/clip-01.mp4' }, { file: 'assets/capture-02.mp4' }]));
    expect(setPlaceholdersAside(project, ['assets/clip-01.mp4'])).toEqual(['assets/clip-01.mp4']);
    expect(existsSync(join(project, 'assets/clip-01.mp4'))).toBe(false);
    expect(readdirSync(join(project, '.rk/placeholders'))).toEqual(['assets_clip-01.mp4.placeholder.mp4']);
    expect(existsSync(join(project, 'assets/capture-02.mp4'))).toBe(true);
    expect(JSON.parse(readFileSync(join(project, '.rk/placeholders.json'), 'utf8'))).toEqual([{ file: 'assets/capture-02.mp4' }]);
  });
});

/** A work directory as rk plan leaves it, with the plan finished by the agent. */
const finishedPlan = (opts: { capture?: boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'rk-make-'));
  mkdirSync(join(dir, 'template'));
  mkdirSync(join(dir, 'project/assets'), { recursive: true });
  writeFileSync(join(dir, 'template/template.json'), JSON.stringify({ canvas: { width: 1080, height: 1920, fps: 30 }, shots: [{ frames: 60 }, { frames: 60 }] }));
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ clipFiles: [{ file: 'assets/clip-01.mp4', shots: [0], shown: 2, seconds: 4 }] }));
  writeFileSync(join(dir, 'fill.json'), JSON.stringify({ shots: [{ footage: 'assets/clip-01.mp4', in: 0 }, { footage: 'assets/capture-02.mp4', in: 0 }], captions: ['một', 'hai'] }));
  if (opts.capture !== false) writeFileSync(join(dir, 'project/assets/capture-02.mp4'), 'a real capture');
  return dir;
};

const runner = (answers: Record<string, Partial<RunResult>>, calls: string[] = []): Runner => async (args) => {
  const key = args.slice(0, 3).join(' ');
  calls.push(args.join(' '));
  const a = answers[key] ?? {};
  return { code: a.code ?? 0, stdout: a.stdout ?? '', stderr: a.stderr ?? '', json: a.json ?? { ok: true } };
};

describe('rk make, stage by stage', () => {
  it('waits for the plan: no plan.json, no fill.json, a TODO, a capture not recorded yet', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'rk-make-'));
    expect((await make(runner({}), {}, { dir: empty })).error).toContain('rk plan');
    const noCapture = finishedPlan({ capture: false });
    const r = await make(runner({}), {}, { dir: noCapture });
    expect(r).toMatchObject({ stage: 'blocked', left: ['assets/capture-02.mp4'] });
    const todo = finishedPlan();
    writeFileSync(join(todo, 'fill.json'), JSON.stringify({ shots: [], captions: ['TODO 1'] }));
    expect((await make(runner({}), {}, { dir: todo })).left).toEqual(['fill.json captions[0]: TODO 1']);
  });

  it('stage 1 drafts the requests and stops', async () => {
    const dir = finishedPlan();
    const calls: string[] = [];
    const r = await make(runner({}, calls), {}, { dir });
    expect(r).toMatchObject({ code: 1, stage: 'requests' });
    expect(JSON.parse(readFileSync(join(dir, 'requests.draft.json'), 'utf8'))[0]).toMatchObject({ file: 'assets/clip-01.mp4', seconds: 4, aspect: '9:16' });
    expect(calls).toEqual([]);
  });

  it('stage 2 checks the list and builds the one message, with the total, and charges nothing', async () => {
    const dir = finishedPlan();
    writeFileSync(join(dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'a hand sets a cup on a wooden desk', seconds: 4, aspect: '9:16' }]));
    mkdirSync(join(dir, 'project/production/inputs'), { recursive: true });
    writeFileSync(join(dir, 'project/production/inputs/summary.json'), JSON.stringify({ totals: { credits: 16.4, unpriced: 0 }, sheets: ['production/inputs/input-sheet.jpg'] }));
    writeFileSync(join(dir, 'project/production/inputs/summary.md'), '# Inputs to confirm');
    const calls: string[] = [];
    const r = await make(runner({ 'video inputs show': { code: 3 } }, calls), { POPOST_GEN_CMD: 'popost video generate' }, { dir, lang: 'vi' });
    expect(r).toMatchObject({ code: 3, stage: 'inputs', credits: 16.4, summary: '# Inputs to confirm' });
    expect(r.sheets?.[0]).toBe(join(dir, 'project/production/inputs/input-sheet.jpg'));
    expect(calls.map((c) => c.split(' ').slice(0, 3).join(' '))).toEqual(['video materials ' + join(dir, 'requests.json'), 'video inputs show']);
    expect(calls.some((c) => c.includes('--confirm'))).toBe(false);
  });

  it('refuses a request list with a TODO, and --confirm without a budget', async () => {
    const dir = finishedPlan();
    writeFileSync(join(dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'TODO the new content' }]));
    expect((await make(runner({}), {}, { dir })).error).toContain('1 chỗ TODO');
    writeFileSync(join(dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'a hand sets a cup down' }]));
    expect((await make(runner({}), {}, { dir, confirm: true })).error).toContain('--max-credits');
  });

  it('stage 3 records the yes, makes the clips within the budget, and reports clips still being made', async () => {
    const dir = finishedPlan();
    writeFileSync(join(dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'a hand sets a cup down' }]));
    const calls: string[] = [];
    const run: Runner = async (args) => {
      calls.push(args.join(' '));
      if (args[1] === 'materials' && args.includes('--confirm')) return { code: 4, stdout: '', stderr: '', json: { pending: [{ file: 'assets/clip-01.mp4' }], chargedCredits: 16.4 } };
      return { code: 0, stdout: '', stderr: '', json: { ok: true } };
    };
    const r = await make(run, {}, { dir, agreed: 'ok, 20 credits', confirm: true, maxCredits: 20, noWait: true });
    expect(r).toMatchObject({ code: 4, stage: 'pending', pending: ['assets/clip-01.mp4'], chargedCredits: 16.4 });
    expect(calls.find((c) => c.startsWith('video inputs confirm'))).toContain('--quote ok, 20 credits');
    expect(calls.find((c) => c.includes('--confirm'))).toContain('--max-credits 20 --no-wait');
  });
});

describe('rk make for a batch', () => {
  it('quoteOnly: stops at the price, and at "ready" when nothing is to be made, without building', async () => {
    const dir = finishedPlan();
    writeFileSync(join(dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'a hand sets a cup down' }]));
    const calls: string[] = [];
    const priced = await make(runner({ 'video inputs show': { code: 3 } }, calls), {}, { dir, quoteOnly: true, agreed: 'ignored here' });
    expect(priced).toMatchObject({ code: 3, stage: 'inputs' });
    expect(calls.some((c) => c.startsWith('video inputs confirm'))).toBe(false);
    writeFileSync(join(dir, 'project/assets/clip-01.mp4'), 'made before');
    const ready = await make(runner({}, calls), {}, { dir, quoteOnly: true });
    expect(ready).toMatchObject({ ok: true, code: 0, stage: 'ready', credits: 0 });
    expect(calls.some((c) => c.startsWith('video template fill') || c.startsWith('video render'))).toBe(false);
    expect((await make(runner({}), {}, { dir, quoteOnly: true, confirm: true, maxCredits: 1 })).code).toBe(2);
  });

  it('says what the clips cost even when a later step stops (the batch counts it)', async () => {
    const dir = finishedPlan();
    writeFileSync(join(dir, 'requests.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', prompt: 'a hand sets a cup down' }]));
    const run: Runner = async (args) => {
      if (args[1] === 'materials' && args.includes('--confirm')) {
        writeFileSync(join(dir, 'project/assets/clip-01.mp4'), 'made');
        return { code: 0, stdout: '', stderr: '', json: { ok: true, chargedCredits: 7.5 } };
      }
      if (args[1] === 'preflight') return { code: 1, stdout: '', stderr: '', json: { ok: false, problems: [{ level: 'error', at: 'scene', message: 'empty' }] } };
      return { code: 0, stdout: '', stderr: '', json: { ok: true } };
    };
    const r = await make(run, {}, { dir, agreed: 'ok', confirm: true, maxCredits: 10 });
    expect(r).toMatchObject({ stage: 'failed', chargedCredits: 7.5 });
  });
});

const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');
const fakeGen = `node ${join(packageRoot(), 'adapters/gen-fake/gen-fake.mjs')}`;

describe.skipIf(!hasPopost() || !existsSync(demo) || !hasMediaTools())('the three commands end to end on the popost demo template (fake generator)', () => {
  it('plan, animatic, then make: requests, the one message, the yes, the clip in place of its placeholder, the render', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-e2e-'));
    cpSync(demo, join(dir, 'template'), { recursive: true });
    const env = { ...process.env, POPOST_GEN_CMD: fakeGen };
    expect((await plan(runPopost, env, { dir, template: 'template' })).ok).toBe(true);

    // the agent finishes the plan: captions and the designed scenes
    const fill = JSON.parse(readFileSync(join(dir, 'fill.draft.json'), 'utf8')) as { shots: { scene?: string }[]; captions: string[]; note?: string };
    fill.captions = ['Xem kết quả trước', 'Chỉ cần ba bước', 'Bước một: chọn ý tưởng', 'Bước hai', 'Theo dõi để xem tiếp'];
    delete fill.note;
    writeFileSync(join(dir, 'fill.json'), JSON.stringify(fill));
    for (const s of fill.shots) {
      if (s.scene) writeFileSync(join(dir, 'project', s.scene), '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:360px;height:640px;overflow:hidden;background:#264653}.c{position:absolute;left:40px;top:120px;width:280px;height:160px;background:#e9c46a}</style></head><body><div class="c"></div></body></html>');
    }
    // a draft first: the clip is a placeholder
    expect((await animatic(runPopost, env, readTemplate(join(dir, 'template')), { dir })).placeholders.map((p) => p.file)).toEqual(['assets/clip-01.mp4']);

    expect((await make(runPopost, env, { dir })).stage).toBe('requests');
    const requests = JSON.parse(readFileSync(join(dir, 'requests.draft.json'), 'utf8')) as { prompt: string }[];
    (requests[0] as { prompt: string }).prompt = 'Bàn tay đặt một tách cà phê lên bàn gỗ, ánh sáng buổi sáng';
    writeFileSync(join(dir, 'requests.json'), JSON.stringify(requests));

    const message = await make(runPopost, env, { dir, lang: 'vi' });
    expect(message.error).toBeUndefined();
    expect(message).toMatchObject({ code: 3, stage: 'inputs' });
    expect(message.summary).toContain('Inputs to confirm');

    const done = await make(runPopost, env, { dir, agreed: 'đồng ý (bộ sinh giả, 0 credits)', confirm: true, maxCredits: 0 });
    expect(done.error).toBeUndefined();
    expect(done).toMatchObject({ ok: true, stage: 'rendered' });
    expect(existsSync(join(dir, 'project/assets/clip-01.mp4.material.json'))).toBe(true);
    expect(readdirSync(join(dir, 'project/.rk/placeholders')).some((f) => f.endsWith('.placeholder.mp4'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'project/.rk/placeholders.json'), 'utf8'))).toEqual([]);
  });
});
