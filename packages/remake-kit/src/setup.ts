/**
 * `rk setup [--yes]` (P0-4): prepares what reading a reference needs, so `rk doctor` turns green without hand work:
 * the Vision text reader (macOS) and popost's light local transcriber (about 160 MB, free, offline afterwards).
 * Without --yes it only says what it would do; downloads happen only with --yes.
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { ocrAdapter, packageRoot, type OcrAdapter } from './adapters';
import type { Runner } from './popost';

export interface SetupStep {
  readonly id: 'ocr' | 'transcriber';
  readonly what: string;
  readonly state: 'ready' | 'todo' | 'done' | 'failed' | 'unavailable';
  readonly detail?: string;
}

export interface SetupDeps {
  readonly run: Runner;
  readonly env: NodeJS.ProcessEnv;
  readonly yes: boolean;
  readonly ocr?: OcrAdapter;
  /** builds the Vision reader; resolves to an error message or null */
  readonly buildOcr?: () => Promise<string | null>;
}

const defaultBuildOcr = (): Promise<string | null> =>
  new Promise((res) => {
    execFile('node', [join(packageRoot(), 'scripts/build-ocr-vision.mjs')], (err, _out, stderr) => res(err ? stderr.trim() || err.message : null));
  });

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export const setup = async (d: SetupDeps): Promise<{ ok: boolean; steps: SetupStep[]; next?: string }> => {
  const steps: SetupStep[] = [];
  const ocr = d.ocr ?? ocrAdapter();
  if (ocr.kind === 'none') {
    steps.push({ id: 'ocr', what: 'trình đọc chữ', state: 'unavailable', detail: ocr.fix });
  } else if (ocr.built) {
    steps.push({ id: 'ocr', what: 'trình đọc chữ Vision', state: 'ready', detail: ocr.path });
  } else if (!d.yes) {
    steps.push({ id: 'ocr', what: 'trình đọc chữ Vision', state: 'todo', detail: 'build bằng swiftc (Xcode Command Line Tools), không tải gì' });
  } else {
    const err = await (d.buildOcr ?? defaultBuildOcr)();
    steps.push(err ? { id: 'ocr', what: 'trình đọc chữ Vision', state: 'failed', detail: err } : { id: 'ocr', what: 'trình đọc chữ Vision', state: 'done', detail: ocr.path });
  }

  const status = await d.run(['video', 'transcriber', 'status'], { env: d.env });
  const prepared = isObj(status.json) && typeof status.json.prepared === 'string' && status.json.prepared ? status.json.prepared : null;
  if (prepared) {
    steps.push({ id: 'transcriber', what: 'bộ nghe lời thoại cục bộ', state: 'ready', detail: prepared });
  } else if (!d.yes) {
    steps.push({ id: 'transcriber', what: 'bộ nghe lời thoại cục bộ', state: 'todo', detail: 'popost video transcriber prepare --light: tải khoảng 160 MB một lần, sau đó chạy trên máy, miễn phí' });
  } else {
    const prep = await d.run(['video', 'transcriber', 'prepare', '--light'], { env: d.env, timeoutMs: 1_200_000 });
    steps.push(prep.code === 0
      ? { id: 'transcriber', what: 'bộ nghe lời thoại cục bộ', state: 'done', detail: 'light' }
      : { id: 'transcriber', what: 'bộ nghe lời thoại cục bộ', state: 'failed', detail: (prep.stderr || prep.stdout).trim().split('\n').pop() });
  }

  const ok = steps.every((s) => s.state === 'ready' || s.state === 'done');
  const todo = steps.some((s) => s.state === 'todo');
  return {
    ok,
    steps,
    next: todo ? 'Chạy lại với --yes để thực hiện các bước "todo".' : ok ? 'Xong. eval "$(rk env)" rồi rk doctor.' : undefined,
  };
};

export const formatSetup = (r: { ok: boolean; steps: SetupStep[]; next?: string }): string =>
  [...r.steps.map((s) => `[${s.state}] ${s.what}${s.detail ? `: ${s.detail}` : ''}`), ...(r.next ? ['', r.next] : [])].join('\n') + '\n';
