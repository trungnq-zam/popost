/**
 * Runs the popost CLI as a child process. rk never imports popost's code: it talks to the same public commands and JSON
 * a user or an agent sees, so a popost update cannot break rk at compile time and rk never patches the popost core.
 *
 * RK_POPOST: the popost command (default `popost`; for example `node /path/to/skills/popost/dist/cli.js`).
 * RK_PROFILE: the popost profile to pass (`popost --profile <name> ...`), as the installed Skill asks agents to do.
 */
import { spawn } from 'node:child_process';

export interface RunResult {
  /** Exit code; 127 when the command could not be started. */
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** stdout parsed as one JSON document, when it is one. */
  readonly json?: unknown;
}

export interface RunOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

export type Runner = (args: readonly string[], opts?: RunOptions) => Promise<RunResult>;

/** The command line that starts popost, profile included. */
export const popostCommand = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const parts = (env.RK_POPOST?.trim() || 'popost').split(/\s+/).filter(Boolean);
  const profile = env.RK_PROFILE?.trim();
  return profile ? [...parts, '--profile', profile] : parts;
};

export const parseJson = (text: string): unknown => {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
};

export const runPopost: Runner = (args, opts = {}) =>
  new Promise((resolve) => {
    const env = opts.env ?? process.env;
    const [cmd, ...pre] = popostCommand(env);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, json: parseJson(stdout) });
    };
    const child = spawn(cmd as string, [...pre, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      stderr += `\nrk: popost ${args.join(' ')} ran longer than ${opts.timeoutMs} ms and was stopped`;
      child.kill('SIGTERM');
    }, opts.timeoutMs ?? 120_000);
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => {
      stderr += err.message;
      done(127);
    });
    child.on('close', (code) => done(code ?? 1));
  });
