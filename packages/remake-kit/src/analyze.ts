/**
 * `rk analyze <video|link>` (P1-1, first of the three commands): reads a reference into a work directory with only
 * the free parts of popost (local text reader and transcriber; no paid transcription or sound analysis unless asked),
 * starts the replication contract, and writes a first elements draft and a one-page brief (ANALYZE.md) with an early
 * quote. A social link is priced (`popost link quote`) but never parsed here: parsing costs credits.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { ocrAdapter } from './adapters';
import { cleanLine, draftElements, needsFromDraft, overlayLines, parseReading, type Reading } from './draft';
import type { Runner } from './popost';
import { parseModels, quote, type Quote } from './quote';

export interface AnalyzeOptions {
  readonly input: string;
  readonly dir?: string;
  /** let popost.ai charge for transcription and sound analysis, within this many credits */
  readonly maxCredits?: number;
}

export interface AnalyzeResult {
  readonly ok: boolean;
  readonly code: number;
  readonly dir?: string;
  readonly reading?: { readonly shots: number; readonly seconds: number; readonly captionLines: number; readonly speech: readonly string[] };
  readonly files?: readonly string[];
  readonly quote?: Quote;
  readonly error?: string;
  readonly link?: unknown;
  readonly next?: readonly string[];
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): unknown => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as unknown) : undefined);

export const isLink = (s: string): boolean => /^https?:\/\//i.test(s);

export const defaultDir = (input: string): string => `remake-${basename(input, extname(input)).replace(/[^\w.-]+/g, '-').slice(0, 40) || 'video'}`;

/** Reads the files describe wrote in <ref>. */
export const loadReading = (ref: string): Reading => {
  const shotsDir = join(ref, 'shots');
  const shotFiles = new Map<number, string>();
  if (existsSync(shotsDir)) {
    for (const f of readdirSync(shotsDir)) {
      const m = /^(\d+)\.md$/.exec(f);
      if (m) shotFiles.set(Number(m[1]) - 1, readFileSync(join(shotsDir, f), 'utf8'));
    }
  }
  return parseReading({
    measure: readJson(join(ref, 'measure.json')),
    text: readJson(join(ref, 'text.json')),
    speech: readJson(join(ref, 'speech.json')),
    shotFiles,
    referenceMd: existsSync(join(ref, 'REFERENCE.md')) ? readFileSync(join(ref, 'REFERENCE.md'), 'utf8') : '',
  });
};

const NEED: Record<string, string> = { clip: 'cảnh quay (clip)', capture: 'quay màn hình', scene: 'đồ hoạ' };

export const brief = (input: string, reading: Reading, draft: Json, q: Quote | undefined): string => {
  const lines = overlayLines(reading);
  const needs = needsFromDraft(reading, draft);
  const out: string[] = [];
  out.push(`# Phân tích video mẫu: ${basename(input)}`, '');
  out.push(`- ${(reading.frames / reading.fps).toFixed(2)} s, ${reading.width}×${reading.height}, ${reading.fps} fps, ${reading.shots.length} cảnh`);
  out.push(`- Lời nói: ${reading.speechKinds.join(', ') || 'chưa rõ'}${reading.speechConfirmed ? '' : ' (CHƯA xác nhận: popost video speech-kind show ref)'}`);
  for (const n of reading.notes) out.push(`- ${n.length > 220 ? `${n.slice(0, 217)}...` : n}`);
  out.push('', '## Các cảnh (bản nháp của rk, phải đối chiếu với khung hình)', '');
  out.push('| Cảnh | Thời gian (s) | Vào cảnh | Nền | Đo được | Nguồn hình (đoán) | Chữ chèn lên hình |', '| --- | --- | --- | --- | --- | --- | --- |');
  reading.shots.forEach((s, i) => {
    const cut = reading.cuts.get(i);
    const own = lines.filter((l) => l.shot === i).map((l) => cleanLine(l.text).replace(/\|/g, '/'));
    out.push(`| ${i + 1} | ${(s.start / reading.fps).toFixed(2)}–${(s.end / reading.fps).toFixed(2)} | ${i === 0 ? 'mở đầu' : (cut?.kind ?? 'cut')} | ${s.background ?? ''} | ${reading.likely.get(i) ?? ''} | ${NEED[needs.shots[i]?.need ?? 'scene']} | ${own.join(' / ')} |`);
  });
  if (q) {
    out.push('', '## Chi phí ước tính (thô, từ bản nháp)', '', 'Nguồn hình ở bảng trên là đoán từ số đo, hay sai (cảnh quay cận tay cầm thường bị đoán là quay màn hình). Sửa bản nháp theo khung hình, lưu template, rồi chạy `rk quote template` để có ước tính đúng.', '');
    for (const t of q.tiers) out.push(`- ${t.tier === 'free' ? '0 đồng' : t.tier === 'budget' ? 'Tiết kiệm' : 'Cao cấp'}: ${t.credits} credits${t.clips.length ? ` (${t.clips.length} clip, ${t.seconds} s, ${t.resolution})` : ''}`);
    out.push(`- Model: ${q.model.label ?? q.model.id} (${q.model.id}); số dư: ${q.balance ?? 'chưa kết nối'}`);
  }
  out.push('', '## Việc tiếp theo', '');
  out.push('1. Mở `ref/opening.jpg` và mọi `ref/shots/NN-frames.jpg`; sửa `ref/elements.draft.json` theo khung hình (mọi chỗ TODO, loại nguồn hình, hộp khung), lưu thành `ref/elements.json`.');
  out.push('2. `popost video elements check ref` cho tới khi "ok": true.');
  out.push('3. Hoàn tất `ref/replication.json` (`popost video replication schema`), gắn bằng chứng, `popost video replication check ref --reference reference.mp4`.');
  out.push('4. `popost video template save ref --out template --name <tên>` rồi `rk quote template` để có báo giá theo template.');
  return out.join('\n') + '\n';
};

export const analyze = async (run: Runner, env: NodeJS.ProcessEnv, o: AnalyzeOptions): Promise<AnalyzeResult> => {
  if (isLink(o.input)) {
    const q = await run(['link', 'quote'], { env });
    return {
      ok: false,
      code: 3,
      link: q.json ?? q.stdout.trim(),
      error: 'link: rk analyze không tự đọc link vì việc lấy nội dung từ link tốn credits popost.ai',
      next: [
        'Cách miễn phí: tải video về máy rồi chạy rk analyze <file>.',
        `Cách có phí: popost link parse ${o.input} --confirm --max-credits <N> --out <thư mục>, sau khi người dùng đồng ý giá ở trên; rồi rk analyze <file video vừa tải>.`,
      ],
    };
  }
  const input = resolve(o.input);
  if (!existsSync(input)) return { ok: false, code: 2, error: `không có file ${input}` };
  const dir = resolve(o.dir ?? defaultDir(input));
  mkdirSync(dir, { recursive: true });
  const reference = join(dir, 'reference.mp4');
  if (resolve(reference) !== input) copyFileSync(input, reference);

  const childEnv: NodeJS.ProcessEnv = { ...env };
  const ocr = ocrAdapter();
  if (!childEnv.POPOST_OCR_CMD && ocr.built && ocr.path) childEnv.POPOST_OCR_CMD = ocr.path;
  childEnv.POPOST_OCR_JOBS ??= '4';

  const args = ['video', 'describe', reference, '--out', join(dir, 'ref'), '--project', join(dir, 'project')];
  if (o.maxCredits !== undefined) args.push('--confirm', '--max-credits', String(o.maxCredits));
  else args.push('--no-sound-analysis');
  let described = await run(args, { env: childEnv, timeoutMs: 900_000 });
  if (described.code === 3 && o.maxCredits === undefined) {
    // popost still wants to charge (hosted transcription): read without speech rather than spend
    described = await run([...args, '--no-speech'], { env: childEnv, timeoutMs: 900_000 });
  }
  if (described.code !== 0) return { ok: false, code: 1, dir, error: `popost video describe failed: ${described.stdout.trim() || described.stderr.trim()}` };

  const ref = join(dir, 'ref');
  await run(['video', 'replication', 'init', ref, '--reference', reference], { env: childEnv });
  const reading = loadReading(ref);
  const draft = draftElements(reading);
  writeFileSync(join(ref, 'elements.draft.json'), JSON.stringify(draft, null, 2));

  let q: Quote | undefined;
  const [models, account] = await Promise.all([run(['video', 'generate', '--models'], { env: childEnv }), run(['account'], { env: childEnv })]);
  const parsed = parseModels(models.json);
  if (parsed.length) {
    const acc = isObj(account.json) && isObj(account.json.credits) ? account.json.credits : undefined;
    q = quote(needsFromDraft(reading, draft), parsed, { balance: acc && typeof acc.balance === 'number' ? acc.balance : null });
  }
  writeFileSync(join(dir, 'ANALYZE.md'), brief(input, reading, draft, q));
  const summary = {
    ok: true,
    code: 0,
    dir,
    reading: { shots: reading.shots.length, seconds: Math.round((reading.frames / reading.fps) * 100) / 100, captionLines: overlayLines(reading).length, speech: reading.speechKinds },
    files: ['reference.mp4', 'ref/', 'ref/elements.draft.json', 'ref/replication.json', 'ANALYZE.md'],
    quote: q,
    next: [
      `Đọc ${join(dir, 'ANALYZE.md')}.`,
      'Mở các ảnh trong ref/, sửa ref/elements.draft.json theo khung hình, lưu thành ref/elements.json, rồi popost video elements check ref.',
      ...(reading.speechConfirmed ? [] : ['Xác nhận loại lời nói: popost video speech-kind show ref, rồi speech-kind confirm.']),
    ],
  };
  writeFileSync(join(dir, 'analyze.json'), JSON.stringify(summary, null, 2));
  return summary;
};
