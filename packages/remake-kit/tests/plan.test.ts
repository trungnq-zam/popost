import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../src/adapters';
import { animatic } from '../src/animatic';
import { buildFillDraft, gates, groundOf, parseSlots, plan, planMarkdown, starterScene } from '../src/plan';
import { runPopost, type Runner, type RunResult } from '../src/popost';
import { readTemplate } from '../src/template';
import { mini, museTemplate } from './fixtures';
import { hasMediaTools, hasPopost } from './helpers';

const showJson = {
  ok: true,
  slots: {
    shots: museTemplate.shots.map((_s, i) => ({ at: `shots[${i}]`, words: i === 5 || i === 6 ? [{ at: 'w' }] : undefined })),
    captions: {
      lines: [
        { at: 'captions[0]', seconds: 1.8, max: { cjk: 20, latin: 37 }, example: { text: 'ARECA BOOKING PMS presents' } },
        { at: 'captions[1]', seconds: 2.2, max: { cjk: 20, latin: 37 }, example: { text: 'drag & drop calendar' }, shown: false },
        { at: 'captions[2]', seconds: 1.6, max: { cjk: 20, latin: 37 }, example: { text: 'private & shared' }, speech: 'on-camera' },
      ],
    },
  },
};
const rawShots = museTemplate.shots.map((s) => ({ elements: { design: [{ kind: 'ground', look: s.index === 7 ? 'black #000000' : 'flat white #fcfcfc' }] } }));

describe('the plan of a remake', () => {
  const slots = parseSlots(showJson);

  it('reads the caption places and the word places of the template', () => {
    expect(slots.captions.map((c) => [c.latin, c.example, c.shown, c.speech])).toEqual([
      [37, 'ARECA BOOKING PMS presents', true, undefined],
      [37, 'drag & drop calendar', false, undefined],
      [37, 'private & shared', true, 'on-camera'],
    ]);
    expect(slots.words).toEqual([0, 0, 0, 0, 0, 1, 1, 0]);
  });

  it('takes the ground colour from the reading, or a dark default', () => {
    expect(groundOf(rawShots[7])).toBe('#000000');
    expect(groundOf({ note: 'footage: ... ground #02feff' })).toBe('#02feff');
    expect(groundOf({})).toBe('#101014');
  });

  it('budget: groups filmed shots of one setting into clips the fill plays on with "continue"', () => {
    const d = buildFillDraft(museTemplate, rawShots, slots, 'budget', mini);
    expect(d.clips.map((c) => [c.file, c.shots])).toEqual([
      ['assets/clip-01.mp4', [0]],
      ['assets/clip-03.mp4', [2, 3, 4, 5]],
      ['assets/clip-07.mp4', [6]],
    ]);
    const shots = d.fill.shots as Record<string, unknown>[];
    expect(shots[1]).toEqual({ footage: 'assets/capture-02.mp4', in: 0 });
    expect(shots.slice(2, 6).map((s) => s.in)).toEqual([0, 'continue', 'continue', 'continue']);
    expect(shots[5]).toMatchObject({ words: [''] });
    expect(shots[7]).toEqual({ scene: 'scenes/shot-08.html' });
    expect(d.fill.captions).toEqual(['TODO 1', 'TODO 2', 'TODO 3']);
    expect(d.scenes.map((s) => s.path)).toEqual(['scenes/shot-08.html']);
    expect(d.scenes[0]?.html).toContain('background: #000000');
  });

  it('premium: one clip per filmed shot; free: no clip, the filmed shots become scenes', () => {
    expect(buildFillDraft(museTemplate, rawShots, slots, 'premium', mini).clips).toHaveLength(6);
    const free = buildFillDraft(museTemplate, rawShots, slots, 'free', mini);
    expect(free.clips).toEqual([]);
    expect(free.scenes).toHaveLength(7);
    expect((free.fill.shots as Record<string, unknown>[])[1]).toEqual({ footage: 'assets/capture-02.mp4', in: 0 });
  });

  it('marks a starter scene so rk todo reports it until it is designed', () => {
    const html = starterScene(2, 1080, 1920, '#123456', 'a <b>card</b>');
    expect(html).toContain('rk-todo');
    expect(html).toContain('width: 1080px; height: 1920px');
    expect(html).not.toContain('<b>');
  });

  it('writes PLAN.md with the shots, the clips, the caption limits and what comes next', () => {
    const d = buildFillDraft(museTemplate, rawShots, slots, 'budget', mini);
    const md = planMarkdown('muse', 'budget', museTemplate, d, slots, undefined, ['Music: the reference own music']);
    expect(md).toContain('| 2 | 3.37 | quay màn hình | `assets/capture-02.mp4` |');
    expect(md).toContain('| `assets/clip-03.mp4` | 3, 4, 5, 6 | 8.2 | 9 |');
    expect(md).toContain('| 2 | 2.2 | 37 / 20 | drag & drop calendar | chỉ nói, không hiện |');
    expect(md).toContain('người trong clip nói');
    expect(md).toContain('rk animatic --fill fill.draft.json');
  });
});

describe('the checks before a template is saved', () => {
  const work = () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-gates-'));
    mkdirSync(join(dir, 'ref'));
    return dir;
  };
  const runner = (answers: Record<string, unknown>): Runner => async (args): Promise<RunResult> => {
    const key = args.slice(0, 3).join(' ');
    return { code: 0, stdout: '', stderr: '', json: answers[key] ?? { ok: true } };
  };
  const ok = { 'video elements check': { ok: true, errors: 0 }, 'video replication check': { ok: true, ready: true } };

  it('stops without elements.json, and while a TODO is left', async () => {
    const dir = work();
    expect((await gates(runner(ok), {}, dir))?.error).toContain('chưa có ref/elements.json');
    writeFileSync(join(dir, 'ref/elements.json'), JSON.stringify({ shots: [{ job: 'TODO: what it does' }] }));
    const r = await gates(runner(ok), {}, dir);
    expect(r?.error).toContain('1 chỗ TODO');
    expect(r?.left?.[0]).toContain('shots[0].job');
  });

  it('stops on errors of popost elements check, an unconfirmed speech kind and an unready contract', async () => {
    const dir = work();
    writeFileSync(join(dir, 'ref/elements.json'), JSON.stringify({ shots: [{ job: 'hook' }] }));
    expect((await gates(runner({ ...ok, 'video elements check': { ok: false, errors: 1, problems: [{ level: 'error', at: 'shots[0]', message: 'no layout' }] } }), {}, dir))?.left).toEqual(['shots[0]: no layout']);
    writeFileSync(join(dir, 'ref/speech.json'), JSON.stringify({ confirmed: false }));
    expect((await gates(runner(ok), {}, dir))?.error).toContain('lời nói');
    writeFileSync(join(dir, 'ref/speech.json'), JSON.stringify({ confirmed: true }));
    expect((await gates(runner({ ...ok, 'video replication check': { ok: true, ready: false, problems: [{ at: 'replication.visual', message: 'not confirmed' }] } }), {}, dir))?.left).toEqual(['replication.visual: not confirmed']);
    expect(await gates(runner(ok), {}, dir)).toBeNull();
  });
});

const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');

describe.skipIf(!hasPopost() || !existsSync(demo) || !hasMediaTools())('rk plan, then rk animatic, on the popost demo template', () => {
  it('plans from a saved template and previews the draft at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-plan-'));
    cpSync(demo, join(dir, 'template'), { recursive: true });
    const r = await plan(runPopost, process.env, { dir, template: 'template', tier: 'budget' });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    const fill = JSON.parse(readFileSync(join(dir, 'fill.draft.json'), 'utf8')) as { shots: Record<string, unknown>[]; captions: string[] };
    expect(fill.shots[0]).toEqual({ footage: 'assets/clip-01.mp4', in: 0 });
    expect(fill.captions).toHaveLength(5);
    expect(readFileSync(join(dir, 'PLAN.md'), 'utf8')).toContain('## Dòng chữ');
    const a = await animatic(runPopost, process.env, readTemplate(join(dir, 'template')), { dir, fill: 'fill.draft.json' });
    expect(a.error).toBeUndefined();
    expect(a.frames).toBe(210);
  });
});
