import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { analyze, defaultDir, isLink } from '../src/analyze';
import { popostCommand, runPopost, type Runner } from '../src/popost';
import { hasMediaTools, hasPopost } from './helpers';

describe('rk analyze', () => {
  it('prices a social link but never parses it (that costs credits)', async () => {
    const calls: string[] = [];
    const run: Runner = async (args) => {
      calls.push(args.join(' '));
      return { code: 0, stdout: '', stderr: '', json: { ok: true, freeLeft: 0, credits: 2 } };
    };
    const r = await analyze(run, {}, { input: 'https://www.tiktok.com/@a/video/1' });
    expect(r.code).toBe(3);
    expect(calls).toEqual(['link quote']);
    expect(r.next?.join(' ')).toContain('--confirm --max-credits');
  });

  it('names the work directory after the file', () => {
    expect(isLink('http://x/y.mp4')).toBe(true);
    expect(isLink('/tmp/a.mp4')).toBe(false);
    expect(defaultDir('/videos/My Ad (final).mp4')).toBe('remake-My-Ad-final-');
  });

  it('says so when the file does not exist', async () => {
    const r = await analyze(async () => ({ code: 0, stdout: '', stderr: '' }), {}, { input: '/nonexistent/x.mp4' });
    expect(r).toMatchObject({ ok: false, code: 2 });
  });
});

/** A 4 s two-shot video drawn here (no binary fixture): a dark card with a caption, a cut, a light card with another. */
const makeReference = (dir: string): string => {
  const page = join(dir, 'ref.html');
  writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:540px;height:960px;overflow:hidden;font-family:Helvetica,Arial,sans-serif}
    .s{position:absolute;inset:0;animation-duration:4s;animation-timing-function:steps(1,end);animation-fill-mode:both}
    .a{background:#1d3557;animation-name:a}.b{background:#f1faee;animation-name:b}
    @keyframes a{0%{opacity:1}50%{opacity:0}100%{opacity:0}}@keyframes b{0%{opacity:0}50%{opacity:1}100%{opacity:1}}
    p{position:absolute;left:40px;top:640px;margin:0;font-size:46px;font-weight:700}
    .a p{color:#fff}.b p{color:#111}</style></head>
    <body><div class="s a"><p>first caption line</p></div><div class="s b"><p>second caption line</p></div></body></html>`);
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify([{ hold: 120 }]));
  const out = join(dir, 'reference-in.mp4');
  const [cmd, ...pre] = popostCommand();
  execFileSync(cmd as string, [...pre, 'video', 'capture', `file://${page}`, '--size', '540x960', '--fps', '30', '--plan', plan, '--out', out], { stdio: 'ignore' });
  return out;
};

describe.skipIf(!hasPopost() || !hasMediaTools())('rk analyze on a drawn two-shot video', () => {
  it('reads it for free into a work directory with a draft and a brief', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rk-analyze-'));
    const input = makeReference(tmp);
    const dir = join(tmp, 'work');
    const r = await analyze(runPopost, process.env, { input, dir });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.reading?.shots).toBe(2);
    for (const f of ['reference.mp4', 'ref/measure.json', 'ref/elements.draft.json', 'ref/replication.json', 'ANALYZE.md', 'analyze.json']) expect(existsSync(join(dir, f))).toBe(true);
    const draft = JSON.parse(readFileSync(join(dir, 'ref/elements.draft.json'), 'utf8')) as { shots: { time: number[] }[] };
    expect(draft.shots).toHaveLength(2);
    expect(draft.shots[1]?.time[0]).toBeCloseTo(2, 1);
    // with a text reader (the Vision reader on macOS) the captions are prefilled
    if (process.platform === 'darwin') expect(r.reading?.captionLines).toBe(2);
    expect(readFileSync(join(dir, 'ANALYZE.md'), 'utf8')).toContain('| 2 |');
  });
});
