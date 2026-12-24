/** The adapters rk ships for popost's `POPOST_*_CMD` plug points, and where their built programs live. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** packages/remake-kit: one level above both src/ (tests) and dist/ (the bundled CLI). */
export const packageRoot = (): string => fileURLToPath(new URL('..', import.meta.url));

export interface OcrAdapter {
  /** `vision` (macOS, Apple Vision) or `none` (no adapter for this system yet). */
  readonly kind: 'vision' | 'none';
  /** The program to put in POPOST_OCR_CMD. */
  readonly path?: string;
  readonly built: boolean;
  /** What to run when it is not built or not available. */
  readonly fix?: string;
}

export const ocrAdapter = (
  platform: NodeJS.Platform = process.platform,
  root: string = packageRoot(),
  exists: (p: string) => boolean = existsSync,
): OcrAdapter => {
  if (platform !== 'darwin') {
    return { kind: 'none', built: false, fix: 'chưa có adapter đọc chữ cho hệ điều hành này (RapidOCR dự kiến ở sprint sau); tạm thời đặt POPOST_OCR_CMD tới trình đọc chữ của bạn' };
  }
  const path = join(root, 'adapters/ocr-vision/bin/vision-ocr');
  return exists(path)
    ? { kind: 'vision', path, built: true }
    : { kind: 'vision', path, built: false, fix: 'npm run build:ocr -w remake-kit' };
};
