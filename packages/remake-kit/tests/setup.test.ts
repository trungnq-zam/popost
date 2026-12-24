import { describe, expect, it } from 'vitest';
import { formatSetup, setup } from '../src/setup';
import type { Runner } from '../src/popost';

const runner = (prepared: string | null, prepareCode = 0) => {
  const calls: string[] = [];
  const run: Runner = async (args) => {
    calls.push(args.join(' '));
    if (args.join(' ') === 'video transcriber status') return { code: 0, stdout: '', stderr: '', json: { ok: true, prepared } };
    return { code: prepareCode, stdout: '', stderr: prepareCode ? 'network down' : '' };
  };
  return { run, calls };
};
const built = { kind: 'vision' as const, path: '/x/vision-ocr', built: true };
const unbuilt = { kind: 'vision' as const, path: '/x/vision-ocr', built: false };

describe('rk setup', () => {
  it('only says what it would do without --yes: no download, no build', async () => {
    const { run, calls } = runner(null);
    let builds = 0;
    const r = await setup({ run, env: {}, yes: false, ocr: unbuilt, buildOcr: async () => (builds++, null) });
    expect(r.ok).toBe(false);
    expect(r.steps.map((s) => s.state)).toEqual(['todo', 'todo']);
    expect(builds).toBe(0);
    expect(calls).toEqual(['video transcriber status']);
    expect(formatSetup(r)).toContain('--yes');
  });

  it('builds the reader and prepares the light transcriber with --yes', async () => {
    const { run, calls } = runner(null);
    const r = await setup({ run, env: {}, yes: true, ocr: unbuilt, buildOcr: async () => null });
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.state)).toEqual(['done', 'done']);
    expect(calls).toContain('video transcriber prepare --light');
  });

  it('does nothing when both are ready', async () => {
    const { run, calls } = runner('light');
    const r = await setup({ run, env: {}, yes: true, ocr: built });
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.state)).toEqual(['ready', 'ready']);
    expect(calls).toEqual(['video transcriber status']);
  });

  it('reports a failed download with its reason', async () => {
    const { run } = runner(null, 1);
    const r = await setup({ run, env: {}, yes: true, ocr: built });
    expect(r.ok).toBe(false);
    expect(r.steps[1]).toMatchObject({ state: 'failed', detail: 'network down' });
  });
});
