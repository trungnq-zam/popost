// Compiles the macOS Vision text reader (adapters/ocr-vision) used as POPOST_OCR_CMD. The binary is not committed.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'darwin') {
  console.log('ocr-vision: skipped (macOS only; use adapters/ocr-rapid on other systems)');
  process.exit(0);
}
const src = join(root, 'adapters/ocr-vision/vision-ocr.swift');
const out = join(root, 'adapters/ocr-vision/bin/vision-ocr');
mkdirSync(dirname(out), { recursive: true });
execFileSync('swiftc', ['-O', src, '-o', out], { stdio: 'inherit' });
console.log(`ocr-vision: built ${out}`);
