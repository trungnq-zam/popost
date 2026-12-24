/** `rk <command>`: the remake toolkit around popost. Sprint 1 ships `doctor` and `env`; later commands follow the roadmap. */
import { ocrAdapter } from './adapters';
import { doctor, formatDoctor } from './doctor';
import { runPopost, type Runner } from './popost';
import { VERSION } from './version';

export interface Io {
  readonly out: (s: string) => void;
  readonly err: (s: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly run: Runner;
  readonly nodeVersion: string;
}

const USAGE = `rk ${VERSION}: bộ công cụ remake video quanh popost

usage: rk <command> [options]

  doctor [--json]   máy này làm được gì cho một remake, còn thiếu gì và lệnh để sửa (chỉ kiểm tra cục bộ, không tốn phí)
  env               in các dòng export cho adapter đã build (dùng: eval "$(rk env)")
  --version         phiên bản rk

Biến môi trường: RK_POPOST (lệnh popost, mặc định "popost"), RK_PROFILE (profile popost, ví dụ claude-code).
`;

export const main = async (argv: readonly string[], io: Io): Promise<number> => {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    io.out(USAGE);
    return cmd ? 0 : 2;
  }
  if (cmd === '--version' || cmd === '-V' || cmd === 'version') {
    io.out(`${VERSION}\n`);
    return 0;
  }
  if (cmd === 'doctor') {
    const report = await doctor({ run: io.run, env: io.env, nodeVersion: io.nodeVersion });
    io.out(rest.includes('--json') ? `${JSON.stringify(report, null, 2)}\n` : formatDoctor(report));
    return report.ok ? 0 : 1;
  }
  if (cmd === 'env') {
    const ocr = ocrAdapter();
    if (ocr.built && ocr.path) {
      io.out(`export POPOST_OCR_CMD="${ocr.path}"\n`);
      return 0;
    }
    io.err(`rk env: chưa có adapter nào được build${ocr.fix ? ` (${ocr.fix})` : ''}\n`);
    return 1;
  }
  io.err(`rk: lệnh không có '${cmd}'\n${USAGE}`);
  return 2;
};

export const defaultIo = (): Io => ({
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  env: process.env,
  run: runPopost,
  nodeVersion: process.version,
});
