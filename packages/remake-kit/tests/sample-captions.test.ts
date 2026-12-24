import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { popostCommand } from '../src/popost';
import { hasPopost, lineWasRead, norm, visionOcr } from './helpers';

/**
 * The standard test reference of the roadmap (muse_1.mp4, a 20 s software ad with 7 captions). Videos are not committed
 * (AGENTS.md): point RK_SAMPLE_VIDEO at your copy to run this test.
 */
const SAMPLE = process.env.RK_SAMPLE_VIDEO;
const CAPTIONS = [
  'ARECA BOOKING PMS',
  'presents',
  'drag & drop calendar',
  'private & shared',
  'rooms in one view',
  '2-way OTA sync',
  'human support',
  '0% commision on',
  'booking engine',
  'Starts from',
  '€29/month',
];

describe.skipIf(!SAMPLE || process.platform !== 'darwin' || !hasPopost())('the standard reference (RK_SAMPLE_VIDEO)', () => {
  it('popost reads every caption line of muse_1.mp4 through the Vision reader', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'rk-sample-')), 'text.json');
    const [cmd, ...pre] = popostCommand();
    execFileSync(cmd as string, [...pre, 'video', 'text', SAMPLE as string, '--out', out], {
      env: { ...process.env, POPOST_OCR_CMD: visionOcr(), POPOST_OCR_JOBS: '4' },
      stdio: 'ignore',
    });
    const cues = (JSON.parse(readFileSync(out, 'utf8')) as { cues: { text: string }[] }).cues;
    const seen = new Set(cues.flatMap((c) => norm(c.text).split(' ')));
    const missing = CAPTIONS.filter((c) => !lineWasRead(c, seen));
    expect(missing).toEqual([]);
  });
});
