import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { packageRoot } from '../src/adapters';
import { popostCommand } from '../src/popost';

/** True when `popost --version` runs (the CLI is installed or RK_POPOST points at a build). */
export const hasPopost = (): boolean => {
  const [cmd, ...pre] = popostCommand();
  try {
    execFileSync(cmd as string, [...pre, '--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

/** Builds the Vision reader when it is missing; returns its path (macOS only). */
export const visionOcr = (): string => {
  const bin = join(packageRoot(), 'adapters/ocr-vision/bin/vision-ocr');
  if (!existsSync(bin)) execFileSync('node', [join(packageRoot(), 'scripts/build-ocr-vision.mjs')], { stdio: 'ignore' });
  return bin;
};

/** Lower case, accents kept, punctuation and spacing reduced, so OCR lines compare by their words. */
export const norm = (s: string): string => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}%€&]+/gu, ' ').trim();

/** Levenshtein distance, for the small spelling slips OCR makes on a busy picture ("callendar"). */
export const editDistance = (a: string, b: string): number => {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0] as number;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j] as number;
      prev[j] = Math.min(up + 1, (prev[j - 1] as number) + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length] as number;
};

/**
 * True when every word of `line` was read somewhere in `seenWords`, a word of 5 letters or more allowing one slip; popost
 * itself corrects such slips to the confirmed caption when it saves a template.
 */
export const lineWasRead = (line: string, seenWords: ReadonlySet<string>): boolean =>
  norm(line).split(' ').every((w) => seenWords.has(w) || (w.length >= 5 && [...seenWords].some((s) => editDistance(w, s) <= 1)));

/** True when popost finds ffmpeg and a browser (`popost video doctor`, which also honours POPOST_FFMPEG / POPOST_CHROME). */
export const hasMediaTools = (): boolean => {
  const [cmd, ...pre] = popostCommand();
  try {
    const out = JSON.parse(execFileSync(cmd as string, [...pre, 'video', 'doctor'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()) as { ffmpeg?: unknown; browser?: unknown };
    return typeof out.ffmpeg === 'string' && out.ffmpeg !== '' && out.browser === true;
  } catch {
    return false;
  }
};
