import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { animatic, placeholderHtml, planPlaceholders } from '../src/animatic';
import { packageRoot } from '../src/adapters';
import { popostCommand, runPopost } from '../src/popost';
import { readTemplate } from '../src/template';
import { museTemplate } from './fixtures';
import { hasMediaTools, hasPopost } from './helpers';

const museFill = {
  shots: [
    { footage: 'assets/clipA.mp4', in: 0 },
    { footage: 'assets/chat-capture.mp4', in: 0 },
    { footage: 'assets/clipB.mp4', in: 0 },
    { footage: 'assets/clipB.mp4', in: 'continue' },
    { footage: 'assets/clipB.mp4', in: 'continue' },
    { footage: 'assets/clipB.mp4', in: 'continue' },
    { footage: 'assets/clipA.mp4', in: 72 },
    { scene: 'scenes/tail.html' },
  ],
};

describe('planPlaceholders', () => {
  it('makes one placeholder per missing file, long enough for every shot that plays it', () => {
    const plan = planPlaceholders(museFill, museTemplate, (f) => f === 'assets/chat-capture.mp4');
    expect(plan.map((p) => p.file)).toEqual(['assets/clipA.mp4', 'assets/clipB.mp4']);
    const a = plan.find((p) => p.file === 'assets/clipA.mp4');
    // shot 7 starts at frame 72 of a 24 fps clip (3 s) and lasts 5.87 s: 8.87 s, plus half a second
    expect(a?.shots).toEqual([0, 6]);
    expect(a?.seconds).toBe(9.4);
    const b = plan.find((p) => p.file === 'assets/clipB.mp4');
    // shots 3-6 continue one another: 1.83 + 1.27 + 1.53 + 3.57 s
    expect(b?.shots).toEqual([2, 3, 4, 5]);
    expect(b?.seconds).toBe(8.7);
    expect(a?.width).toBe(720);
    expect(a?.height).toBe(1280);
    expect(a?.label).toContain('laptop');
    // shots of one layout name it once
    expect(b?.label.split(' · ')).toEqual(['tablet 1', 'tablet 2', 'tablet 3', 'tablet 4']);
    expect(planPlaceholders({ shots: [{ footage: 'x.mp4', in: 0 }, { footage: 'x.mp4', in: 'continue' }] }, { ...museTemplate, shots: museTemplate.shots.map((s) => ({ ...s, layout: 'same' })) }, () => false)[0]?.label).toBe('same');
  });

  it('leaves real footage alone', () => {
    expect(planPlaceholders(museFill, museTemplate, () => true)).toEqual([]);
  });

  it('escapes the label it shows', () => {
    const html = placeholderHtml({ file: 'a<b>.mp4', shots: [0], seconds: 2, width: 720, height: 1280, label: '<script>' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');

describe.skipIf(!hasPopost() || !existsSync(demo) || !hasMediaTools())('rk animatic on the popost demo template', () => {
  it('captures a placeholder for the missing clip, fills and renders the whole draft', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-animatic-'));
    cpSync(demo, join(dir, 'template'), { recursive: true });
    const fill = JSON.parse(readFileSync(join(dir, 'template', 'fill.json'), 'utf8')) as { shots: unknown[] };
    fill.shots[0] = { footage: 'assets/missing-clip.mp4', in: 0 };
    writeFileSync(join(dir, 'fill.json'), JSON.stringify(fill));

    const tpl = readTemplate(join(dir, 'template'));
    const r = await animatic(runPopost, process.env, tpl, { dir });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.placeholders.map((p) => p.file)).toEqual(['assets/missing-clip.mp4']);
    expect(existsSync(join(dir, 'project/assets/missing-clip.mp4'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'project/.rk/placeholders.json'), 'utf8'))).toHaveLength(1);
    expect(r.frames).toBe(tpl.frames);

    // the draft is a real video of the template's length
    const [cmd, ...pre] = popostCommand();
    const probe = JSON.parse(execFileSync(cmd as string, [...pre, 'video', 'probe', r.draft as string]).toString()) as { frames: number };
    expect(probe.frames).toBe(tpl.frames);
  });
});
