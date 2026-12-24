/**
 * `rk doctor`: one screen that says what this machine can do for a remake and what is missing, capability by capability,
 * with the provider of each and the command that fixes it. Only local checks: nothing is sent, nothing is charged.
 */
import { ocrAdapter, type OcrAdapter } from './adapters';
import { C2PA_FIX, type C2paTool } from './c2pa';
import type { Runner } from './popost';

export type Status = 'ok' | 'missing' | 'optional';

export interface Capability {
  readonly id: 'readText' | 'transcribe' | 'speak' | 'generate' | 'music';
  readonly label: string;
  /** Who provides it: an environment variable of the user's own, `local`, `popost.ai`, or null. */
  readonly provider: string | null;
  /** `missing` blocks reading a reference; `optional` only matters when the task needs it. */
  readonly status: Status;
  readonly fix?: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly node: { readonly version: string; readonly ok: boolean };
  readonly popost: {
    readonly found: boolean;
    readonly version?: string;
    readonly install?: string;
    readonly latest?: string;
    readonly fix?: string;
  };
  readonly media: { readonly ffmpeg: string | null; readonly browser: boolean };
  readonly account: { readonly connected: boolean; readonly source: string | null };
  readonly ocr: OcrAdapter;
  /** c2patool, for the Content Credentials of videos with AI clips (rk export); optional */
  readonly c2pa: C2paTool;
  readonly capabilities: readonly Capability[];
  readonly notes: readonly string[];
}

export interface DoctorDeps {
  readonly run: Runner;
  readonly env: NodeJS.ProcessEnv;
  readonly nodeVersion: string;
  readonly ocr?: OcrAdapter;
  readonly c2pa?: C2paTool;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Node ^20.19.0 || >=22.12.0, the range the repository and Vite require. */
export const nodeOk = (version: string): boolean => {
  const m = /^v?(\d+)\.(\d+)/.exec(version);
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return (major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22;
};

export const LLM_NOTE =
  'Khoá model ngôn ngữ (Anthropic, OpenAI, Gemini…) không sinh được video, ảnh hay giọng nói: mỗi năng lực ở trên cần dịch vụ riêng (popost.ai, công cụ cục bộ, hoặc adapter tới dịch vụ bạn có key).';

export const doctor = async (deps: DoctorDeps): Promise<DoctorReport> => {
  const { run, env } = deps;
  const node = { version: deps.nodeVersion, ok: nodeOk(deps.nodeVersion) };
  const ocr = deps.ocr ?? ocrAdapter();
  const c2pa = deps.c2pa ?? { tool: null };
  const notes: string[] = [];

  const version = await run(['--version'], { env });
  if (version.code !== 0) {
    return {
      ok: false,
      node,
      popost: {
        found: false,
        fix: 'cài popost: `npm install -g popost && popost install`, hoặc từ repo: `npm run build:skill` rồi `cd skills/popost && npm link` (hay đặt RK_POPOST)',
      },
      media: { ffmpeg: null, browser: false },
      account: { connected: false, source: null },
      ocr,
      c2pa,
      capabilities: [],
      notes: [`không chạy được popost: ${version.stderr.trim().split('\n').pop() ?? ''}`.trim(), LLM_NOTE],
    };
  }

  const [update, video, transcriber, auth] = await Promise.all([
    run(['update', '--check'], { env }),
    run(['video', 'doctor'], { env }),
    run(['video', 'transcriber', 'status'], { env }),
    run(['auth', 'status'], { env }),
  ]);
  const up = obj(update.json);
  const vd = obj(video.json);
  const tools = obj(vd.tools);
  const tr = obj(transcriber.json);
  const au = obj(auth.json);

  const source = str(au.source);
  const connected = source !== null && source !== 'none';
  const ffmpeg = str(vd.ffmpeg);
  const browser = vd.browser === true;

  const ocrFromEnv = str(env.POPOST_OCR_CMD);
  const readText: Capability = str(tools.readText) || ocrFromEnv
    ? { id: 'readText', label: 'Đọc chữ trên hình', provider: str(tools.readText) ?? 'POPOST_OCR_CMD', status: 'ok' }
    : {
        id: 'readText',
        label: 'Đọc chữ trên hình',
        provider: null,
        status: 'missing',
        fix: ocr.built && ocr.path ? `export POPOST_OCR_CMD="${ocr.path}"  (hoặc: eval "$(rk env)")` : ocr.fix,
      };

  const transcribeProvider = str(tools.transcribe) ?? (str(tr.prepared) ? 'local' : null);
  const transcribe: Capability = transcribeProvider
    ? { id: 'transcribe', label: 'Nghe lời thoại', provider: transcribeProvider, status: 'ok' }
    : {
        id: 'transcribe',
        label: 'Nghe lời thoại',
        provider: null,
        status: 'missing',
        fix: '`popost video transcriber prepare --light` (khoảng 160 MB, chạy trên máy, miễn phí), hoặc `popost auth login` để dùng popost.ai',
      };

  const speak: Capability = {
    id: 'speak',
    label: 'Giọng đọc (TTS)',
    provider: str(tools.speak) ?? (connected ? 'popost.ai' : null),
    status: str(tools.speak) || connected ? 'ok' : 'optional',
    fix: str(tools.speak) || connected ? undefined : 'chỉ cần khi video mẫu có lời dẫn: `popost auth login` hoặc POPOST_TTS_CMD',
  };
  const generate: Capability = {
    id: 'generate',
    label: 'Sinh clip / ảnh',
    provider: str(tools.generate),
    status: str(tools.generate) ? 'ok' : 'optional',
    fix: str(tools.generate)
      ? undefined
      : connected
        ? 'export POPOST_GEN_CMD="popost video generate" (credits popost.ai, luôn báo giá trước), hoặc adapter tới dịch vụ video của bạn'
        : 'chỉ cần cho cảnh quay AI: `popost auth login` rồi POPOST_GEN_CMD="popost video generate", hoặc adapter riêng',
  };
  const music: Capability = {
    id: 'music',
    label: 'Nhạc sinh bằng AI',
    provider: str(tools.music),
    status: str(tools.music) ? 'ok' : 'optional',
    fix: str(tools.music) ? undefined : 'không bắt buộc: mặc định giữ nhạc của video mẫu hoặc dùng file nhạc của bạn',
  };
  const capabilities = [readText, transcribe, speak, generate, music];

  if (up.updateAvailable === true) notes.push(`popost ${str(up.latest)} đã có (đang dùng ${str(up.current)}): ${str(up.install) === 'source' ? 'git pull upstream rồi npm run build:skill' : 'popost update'}`);
  if (!connected) notes.push('chưa kết nối tài khoản popost.ai: vẫn làm được phần cục bộ; cần khi đọc nội dung từ link hoặc dùng model của popost.ai (`popost auth login --no-wait`)');
  notes.push(LLM_NOTE);

  const ok = node.ok && ffmpeg !== null && browser && readText.status === 'ok' && transcribe.status === 'ok';
  return {
    ok,
    node,
    popost: { found: true, version: version.stdout.trim(), install: str(up.install) ?? undefined, latest: str(up.latest) ?? undefined },
    media: { ffmpeg, browser },
    account: { connected, source },
    ocr,
    c2pa,
    capabilities,
    notes,
  };
};

const mark = (s: Status | boolean): string => (s === true || s === 'ok' ? 'OK  ' : s === 'optional' ? 'tuỳ' : 'THIẾU');

/** The report as text for a terminal. */
export const formatDoctor = (r: DoctorReport): string => {
  const lines: string[] = [];
  lines.push(`rk doctor: ${r.ok ? 'sẵn sàng remake' : 'còn thiếu, xem các dòng THIẾU'}`);
  lines.push('');
  lines.push(`[${mark(r.node.ok)}] Node ${r.node.version}${r.node.ok ? '' : ' (cần ^20.19.0 hoặc >=22.12.0)'}`);
  if (!r.popost.found) {
    lines.push(`[${mark(false)}] popost: không tìm thấy -> ${r.popost.fix}`);
  } else {
    lines.push(`[${mark(true)}] popost ${r.popost.version}${r.popost.install ? ` (${r.popost.install})` : ''}`);
    lines.push(`[${mark(r.media.ffmpeg !== null)}] ffmpeg ${r.media.ffmpeg ?? 'không có'}`);
    lines.push(`[${mark(r.media.browser)}] Chrome/Chromium ${r.media.browser ? 'có' : 'không có'}`);
    lines.push(`[${r.account.connected ? 'OK  ' : 'tuỳ'}] tài khoản popost.ai ${r.account.connected ? 'đã kết nối' : 'chưa kết nối'}`);
    lines.push(`[${r.c2pa.tool ? 'OK  ' : 'tuỳ'}] c2patool (nhãn C2PA cho video có clip AI) ${r.c2pa.tool ? r.c2pa.version ?? 'có' : `không có\n        -> ${C2PA_FIX}`}`);
    lines.push('');
    lines.push('Năng lực:');
    for (const c of r.capabilities) {
      lines.push(`[${mark(c.status)}] ${c.label}: ${c.provider ?? '—'}${c.fix ? `\n        -> ${c.fix}` : ''}`);
    }
  }
  if (r.notes.length) {
    lines.push('');
    for (const n of r.notes) lines.push(`- ${n}`);
  }
  return lines.join('\n') + '\n';
};
