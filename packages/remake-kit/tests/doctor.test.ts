import { describe, expect, it } from 'vitest';
import { doctor, formatDoctor, LLM_NOTE, nodeOk } from '../src/doctor';
import type { RunResult, Runner } from '../src/popost';

/** A popost stand-in: answers each command with a canned JSON document. */
const fake = (answers: Record<string, Partial<RunResult> & { json?: unknown }>): Runner => async (args) => {
  const key = args.join(' ');
  const a = answers[key];
  if (!a) return { code: 2, stdout: '', stderr: `unexpected: ${key}` };
  const stdout = a.stdout ?? (a.json !== undefined ? JSON.stringify(a.json) : '');
  return { code: a.code ?? 0, stdout, stderr: a.stderr ?? '', json: a.json };
};

const healthy = {
  '--version': { stdout: '4.6.32\n' },
  'update --check': { json: { ok: true, current: '4.6.32', latest: '4.6.32', updateAvailable: false, install: 'source' } },
  'video doctor': { json: { ok: true, ffmpeg: '8.1.1', browser: true, tools: { readText: 'POPOST_OCR_CMD', transcribe: 'local', speak: null, generate: null, music: null } } },
  'video transcriber status': { json: { ok: true, prepared: 'light' } },
  'auth status': { json: { ok: true, source: 'none' } },
};
const builtOcr = { kind: 'vision' as const, path: '/kit/adapters/ocr-vision/bin/vision-ocr', built: true };

describe('nodeOk', () => {
  it('accepts the versions the repository supports and refuses the others', () => {
    expect(nodeOk('v20.19.0')).toBe(true);
    expect(nodeOk('v22.12.0')).toBe(true);
    expect(nodeOk('v24.1.0')).toBe(true);
    expect(nodeOk('v20.18.9')).toBe(false);
    expect(nodeOk('v22.11.0')).toBe(false);
    expect(nodeOk('v18.20.0')).toBe(false);
  });
});

describe('rk doctor', () => {
  it('is ready when the media tools, a text reader and a transcriber are there, with no account', async () => {
    const r = await doctor({ run: fake(healthy), env: {}, nodeVersion: 'v22.22.2', ocr: builtOcr });
    expect(r.ok).toBe(true);
    expect(r.popost).toMatchObject({ found: true, version: '4.6.32', install: 'source' });
    expect(r.capabilities.find((c) => c.id === 'readText')).toMatchObject({ status: 'ok' });
    expect(r.capabilities.find((c) => c.id === 'transcribe')).toMatchObject({ status: 'ok', provider: 'local' });
    expect(r.capabilities.find((c) => c.id === 'generate')).toMatchObject({ status: 'optional' });
    expect(r.notes).toContain(LLM_NOTE);
  });

  it('names the export line of the built Vision reader when no text reader is set', async () => {
    const run = fake({ ...healthy, 'video doctor': { json: { ok: true, ffmpeg: '8.1.1', browser: true, tools: { readText: null, transcribe: null } } } });
    const r = await doctor({ run, env: {}, nodeVersion: 'v22.22.2', ocr: builtOcr });
    expect(r.ok).toBe(false);
    const read = r.capabilities.find((c) => c.id === 'readText');
    expect(read).toMatchObject({ status: 'missing' });
    expect(read?.fix).toContain(`export POPOST_OCR_CMD="${builtOcr.path}"`);
    // the transcriber is still found from its own status, though video doctor did not name it
    expect(r.capabilities.find((c) => c.id === 'transcribe')).toMatchObject({ status: 'ok', provider: 'local' });
  });

  it('asks to build the adapter when it is not built yet', async () => {
    const run = fake({ ...healthy, 'video doctor': { json: { ok: true, ffmpeg: '8.1.1', browser: true, tools: {} } } });
    const r = await doctor({ run, env: {}, nodeVersion: 'v22.22.2', ocr: { kind: 'vision', path: '/x', built: false, fix: 'npm run build:ocr -w remake-kit' } });
    expect(r.capabilities.find((c) => c.id === 'readText')?.fix).toBe('npm run build:ocr -w remake-kit');
  });

  it('says how to install popost when it cannot be started', async () => {
    const run = fake({ '--version': { code: 127, stderr: 'spawn popost ENOENT' } });
    const r = await doctor({ run, env: {}, nodeVersion: 'v22.22.2', ocr: builtOcr });
    expect(r.ok).toBe(false);
    expect(r.popost.found).toBe(false);
    expect(r.popost.fix).toContain('npm install -g popost');
    expect(formatDoctor(r)).toContain('popost: không tìm thấy');
  });

  it('offers popost.ai generation only through a priced command once an account is connected', async () => {
    const run = fake({ ...healthy, 'auth status': { json: { ok: true, source: 'connection' } } });
    const r = await doctor({ run, env: {}, nodeVersion: 'v22.22.2', ocr: builtOcr });
    expect(r.account.connected).toBe(true);
    expect(r.capabilities.find((c) => c.id === 'speak')).toMatchObject({ status: 'ok', provider: 'popost.ai' });
    expect(r.capabilities.find((c) => c.id === 'generate')?.fix).toContain('POPOST_GEN_CMD="popost video generate"');
  });

  it('prints a readable report', async () => {
    const r = await doctor({ run: fake(healthy), env: {}, nodeVersion: 'v22.22.2', ocr: builtOcr });
    const text = formatDoctor(r);
    expect(text).toContain('rk doctor: sẵn sàng remake');
    expect(text).toContain('Đọc chữ trên hình');
    expect(text).toContain('Nghe lời thoại: local');
  });
});
