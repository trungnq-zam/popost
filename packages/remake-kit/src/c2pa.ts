/**
 * Content Credentials (C2PA) for a video with AI-generated clips (P2-5), through c2patool, the Content Authenticity
 * Initiative's command-line tool (`brew install c2patool`; RK_C2PATOOL names another command). Checked with
 * c2patool 0.29.1 on 2026-12-24.
 *
 * The manifest declares one action, `c2pa.created`, with the IPTC digital source type `compositeSynthetic`
 * ("Composite including generative AI elements": a mix of several elements, at least one of which is generative AI),
 * which is what a remake is: graphics, captions and filmed or generated clips. (`compositeWithTrainedAlgorithmicMedia`
 * means "edited using generative AI", such as inpainting, and `trainedAlgorithmicMedia` a picture made entirely by a
 * model: neither fits.)
 *
 * Without a signing key of its own, c2patool signs with its built-in test certificate: the manifest is valid but a
 * validator reports the signer as untrusted (`signingCredential.untrusted`). A key of one's own is configured in
 * c2patool's settings (C2PATOOL_SETTINGS or ~/.config/c2pa/c2pa.toml); rk never handles the key.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { VERSION } from './version';

export const IPTC = 'http://cv.iptc.org/newscodes/digitalsourcetype/';
export const COMPOSITE_SYNTHETIC = `${IPTC}compositeSynthetic`;

export interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}
export type Exec = (cmd: string, args: readonly string[]) => Promise<ExecResult>;

/** Runs a command; code 127 when it cannot be started. */
export const execCommand: Exec = (cmd, args) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const child = spawn(cmd, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (e) => resolve({ code: 127, stdout, stderr: stderr + e.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

export const c2patoolCommand = (env: NodeJS.ProcessEnv): string => env.RK_C2PATOOL?.trim() || 'c2patool';
export const C2PA_FIX = 'brew install c2patool (macOS), hoặc cargo install c2patool; RK_C2PATOOL trỏ tới lệnh khác';

export interface C2paTool {
  readonly tool: string | null;
  readonly version?: string;
}

export const detectC2pa = async (env: NodeJS.ProcessEnv, exec: Exec = execCommand): Promise<C2paTool> => {
  const cmd = c2patoolCommand(env);
  const r = await exec(cmd, ['--version']);
  if (r.code !== 0) return { tool: null };
  return { tool: cmd, version: /(\d+\.\d+\.\d+)/.exec(r.stdout)?.[1] };
};

/** The manifest definition for a remake: created, as a composite with generative AI elements. */
export const manifestFor = (title: string): Record<string, unknown> => ({
  claim_generator_info: [{ name: 'remake-kit', version: VERSION }],
  title,
  assertions: [
    {
      label: 'c2pa.actions',
      data: { actions: [{ action: 'c2pa.created', digitalSourceType: COMPOSITE_SYNTHETIC, softwareAgent: { name: 'remake-kit' } }] },
    },
  ],
});

export interface Credentials {
  /** the active manifest declares generative AI (compositeSynthetic or trainedAlgorithmicMedia) */
  readonly ai: boolean;
  readonly digitalSourceType?: string;
  /** c2patool's verdict on the manifest itself (`Valid`, `Trusted`, `Invalid`) */
  readonly state?: string;
  /** the signer is on c2patool's trust list (false with its test certificate) */
  readonly trusted: boolean;
  readonly signer?: string;
  readonly problems: readonly string[];
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** What `c2patool <file>` prints, read: the active manifest's AI declaration and the validation. */
export const readCredentials = (report: unknown): Credentials | undefined => {
  if (!isObj(report) || !isObj(report.manifests) || typeof report.active_manifest !== 'string') return undefined;
  const m = report.manifests[report.active_manifest];
  if (!isObj(m)) return undefined;
  const actions = (Array.isArray(m.assertions) ? m.assertions.filter(isObj) : [])
    .filter((a) => typeof a.label === 'string' && a.label.startsWith('c2pa.actions'))
    .flatMap((a) => (isObj(a.data) && Array.isArray(a.data.actions) ? a.data.actions.filter(isObj) : []));
  const source = actions.map((a) => a.digitalSourceType).find((s): s is string => typeof s === 'string');
  const status = (Array.isArray(report.validation_status) ? report.validation_status.filter(isObj) : []).map((s) => String(s.code));
  const sig = isObj(m.signature_info) ? m.signature_info : {};
  return {
    ai: !!source && /(compositeSynthetic|trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia)$/.test(source),
    ...(source ? { digitalSourceType: source } : {}),
    ...(typeof report.validation_state === 'string' ? { state: report.validation_state } : {}),
    trusted: !status.includes('signingCredential.untrusted'),
    ...(typeof sig.issuer === 'string' ? { signer: sig.issuer } : {}),
    problems: status.filter((c) => c !== 'signingCredential.untrusted' && !c.endsWith('.skipped')),
  };
};

export interface SignResult {
  readonly ok: boolean;
  readonly output?: string;
  readonly credentials?: Credentials;
  readonly error?: string;
}

/** Adds the manifest to `input`, writes `output`, and reads it back to check the AI declaration is there. */
export const signVideo = async (env: NodeJS.ProcessEnv, input: string, output: string, exec: Exec = execCommand): Promise<SignResult> => {
  const cmd = c2patoolCommand(env);
  const manifest = join(mkdtempSync(join(tmpdir(), 'rk-c2pa-')), 'manifest.json');
  writeFileSync(manifest, JSON.stringify(manifestFor(basename(output))));
  const signed = await exec(cmd, [input, '-m', manifest, '-o', output, '-f']);
  if (signed.code !== 0) return { ok: false, error: (signed.stderr.trim() || signed.stdout.trim()).split('\n').slice(-3).join(' ') };
  const read = await exec(cmd, [output]);
  let report: unknown;
  try {
    report = JSON.parse(read.stdout.slice(read.stdout.indexOf('{')));
  } catch {
    report = undefined;
  }
  const credentials = readCredentials(report);
  if (!credentials?.ai) return { ok: false, output, error: 'c2patool đã chạy nhưng file ra không có khai báo AI trong manifest' };
  if (credentials.state === 'Invalid' || credentials.problems.length) return { ok: false, output, credentials, error: `manifest không hợp lệ: ${credentials.problems.join(', ') || credentials.state}` };
  return { ok: true, output, credentials };
};
