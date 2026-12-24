/** A work directory after rk publish: the saved template, fill.json, plan.json, a variant, and a queue of posts. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeQueue, type QueueItem } from '../src/publish';

export const POSTED_AT = '2026-12-17T09:00:00.000Z';

export const postedWork = (items: (Partial<QueueItem> & { id: string })[]) => {
  const work = mkdtempSync(join(tmpdir(), 'rk-metrics-'));
  mkdirSync(join(work, 'template'), { recursive: true });
  const shots = [83, 101, 55, 38, 46, 107, 176, 3].map((frames, i) => ({ frames, elements: i === 0 ? { job: 'hook: the brand presents the product' } : {} }));
  writeFileSync(join(work, 'template', 'template.json'), JSON.stringify({ canvas: { width: 1080, height: 1920, fps: 30 }, frames: 609, shots }));
  writeFileSync(join(work, 'template', 'slots.json'), JSON.stringify({ captions: { lines: [{ example: { text: 'ARECA BOOKING PMS presents' } }] } }));
  writeFileSync(join(work, 'fill.json'), JSON.stringify({ shots: shots.map(() => ({})), captions: ['Bạn đang hỏi AI\nsai cách?', 'giao vai trò rõ ràng'] }));
  writeFileSync(join(work, 'plan.json'), JSON.stringify({ ok: true, tier: 'budget', clips: 3 }));
  mkdirSync(join(work, 'export', 'tiktok'), { recursive: true });
  mkdirSync(join(work, 'variants', 'hook-b', 'export', 'tiktok'), { recursive: true });
  writeFileSync(join(work, 'variants', 'hook-b', 'fill.json'), JSON.stringify({ shots: shots.map(() => ({})), captions: ['Đừng <b>hỏi</b> AI như vậy'] }));
  const queue = items.map((x): QueueItem => ({
    folder: join(work, 'export', 'tiktok'),
    platform: 'tiktok',
    at: POSTED_AT,
    mode: 'draft',
    title: 'Hỏi AI đúng cách',
    isAigc: true,
    state: 'posted',
    attempts: 1,
    history: [],
    ...x,
  }));
  writeQueue(work, queue);
  return { work, variantFolder: join(work, 'variants', 'hook-b', 'export', 'tiktok') };
};

/** An ISO time `days` (and `hours`) after POSTED_AT. */
export const after = (days: number, hours = 0): string => new Date(Date.parse(POSTED_AT) + days * 86_400_000 + hours * 3_600_000).toISOString();
