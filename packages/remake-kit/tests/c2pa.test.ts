import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPOSITE_SYNTHETIC, detectC2pa, execCommand, manifestFor, readCredentials, signVideo, type Exec } from '../src/c2pa';
import { exportVideo } from '../src/export';
import { runPopost } from '../src/popost';
import { hasMediaTools, hasPopost } from './helpers';

/** What c2patool 0.29.1 printed for a video signed with its test certificate (trimmed to the parts rk reads). */
const report = (source = COMPOSITE_SYNTHETIC, status: string[] = ['signingCredential.untrusted']) => ({
  active_manifest: 'urn:c2pa:1',
  manifests: {
    'urn:c2pa:1': {
      assertions: [
        { label: 'c2pa.actions.v2', data: { actions: [{ action: 'c2pa.created', digitalSourceType: source, softwareAgent: { name: 'remake-kit' } }] } },
        { label: 'c2pa.hash.bmff.v3', data: { alg: 'sha256' } },
      ],
      claim_generator_info: [{ name: 'remake-kit', version: '0.1.0' }],
      signature_info: { alg: 'Es256', common_name: 'C2PA Signer', issuer: 'C2PA Test Signing Cert' },
      title: 'final.mp4',
    },
  },
  validation_state: 'Valid',
  validation_status: status.map((code) => ({ code, explanation: code })),
});

const hasC2patool = (() => {
  try {
    execFileSync(process.env.RK_C2PATOOL || 'c2patool', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** A stand-in for c2patool: "signs" by copying with a marker at the end, then prints `printed` when asked to read. */
const fakeTool = (printed: unknown, opts: { missing?: boolean; failSign?: boolean } = {}): { exec: Exec; calls: string[][] } => {
  const calls: string[][] = [];
  const exec: Exec = async (_cmd, args) => {
    calls.push([...args]);
    if (opts.missing) return { code: 127, stdout: '', stderr: 'spawn c2patool ENOENT' };
    if (args[0] === '--version') return { code: 0, stdout: 'c2patool 0.29.1\n', stderr: '' };
    if (args.includes('-m')) {
      if (opts.failSign) return { code: 1, stdout: '', stderr: 'Error: unsupported file type' };
      const out = args[args.indexOf('-o') + 1] as string;
      copyFileSync(args[0] as string, out);
      writeFileSync(out, Buffer.concat([readFileSync(out), Buffer.from('C2PA-SIGNED')]));
      return { code: 0, stdout: 'Note: Using default private key and signing certificate.\n', stderr: '' };
    }
    return { code: 0, stdout: `\n${JSON.stringify(printed)}`, stderr: '' };
  };
  return { exec, calls };
};

describe('Content Credentials', () => {
  it('declares a creation of the composite kind that includes generative AI', () => {
    expect(manifestFor('final-tiktok.mp4')).toEqual({
      claim_generator_info: [{ name: 'remake-kit', version: expect.any(String) }],
      title: 'final-tiktok.mp4',
      assertions: [{ label: 'c2pa.actions', data: { actions: [{ action: 'c2pa.created', digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/compositeSynthetic', softwareAgent: { name: 'remake-kit' } }] } }],
    });
  });

  it('reads c2patool: the AI declaration, the test certificate as untrusted, other problems', () => {
    expect(readCredentials(report())).toEqual({ ai: true, digitalSourceType: COMPOSITE_SYNTHETIC, state: 'Valid', trusted: false, signer: 'C2PA Test Signing Cert', problems: [] });
    expect(readCredentials(report('http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture', [])))?.toMatchObject({ ai: false, trusted: true });
    expect(readCredentials(report(COMPOSITE_SYNTHETIC, ['assertion.dataHash.mismatch']))?.problems).toEqual(['assertion.dataHash.mismatch']);
    expect(readCredentials({ manifests: {} })).toBeUndefined();
  });

  it('signs, then reads back to check the declaration is there; says why when it is not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-c2pa-'));
    writeFileSync(join(dir, 'in.mp4'), 'video');
    const ok = fakeTool(report());
    expect(await signVideo({}, join(dir, 'in.mp4'), join(dir, 'out.mp4'), ok.exec)).toMatchObject({ ok: true, credentials: { ai: true, trusted: false } });
    expect(ok.calls[0]?.slice(0, 2)).toEqual([join(dir, 'in.mp4'), '-m']);
    expect(ok.calls[0]?.slice(-3)).toEqual(['-o', join(dir, 'out.mp4'), '-f']);
    expect(JSON.parse(readFileSync(ok.calls[0]?.[2] as string, 'utf8')).title).toBe('out.mp4');
    expect((await signVideo({}, join(dir, 'in.mp4'), join(dir, 'out.mp4'), fakeTool(report(), { failSign: true }).exec)).error).toContain('unsupported file type');
    expect((await signVideo({}, join(dir, 'in.mp4'), join(dir, 'out.mp4'), fakeTool({}).exec)).error).toContain('không có khai báo AI');
    expect(await detectC2pa({ RK_C2PATOOL: 'c2patool' }, fakeTool(report()).exec)).toEqual({ tool: 'c2patool', version: '0.29.1' });
    expect(await detectC2pa({}, fakeTool(report(), { missing: true }).exec)).toEqual({ tool: null });
  });

  it.skipIf(!hasC2patool || !hasMediaTools())('with the real c2patool: the signed MP4 carries the AI declaration', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-c2pa-real-'));
    execFileSync(process.env.POPOST_FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, 'in.mp4')]);
    const r = await signVideo(process.env, join(dir, 'in.mp4'), join(dir, 'out.mp4'), execCommand);
    expect(r).toMatchObject({ ok: true, credentials: { ai: true, digitalSourceType: COMPOSITE_SYNTHETIC } });
  });
});

describe.skipIf(!hasPopost() || !hasMediaTools())('rk export with AI clips', () => {
  const work = () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-export-c2pa-'));
    execFileSync(process.env.POPOST_FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x1d3557:s=1080x1920:d=1', '-f', 'lavfi', '-i', 'sine=d=1', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(dir, 'final.mp4')]);
    mkdirSync(join(dir, 'project', 'assets'), { recursive: true });
    writeFileSync(join(dir, 'project', 'assets', 'clip-01.material.json'), '{}');
    return dir;
  };

  it('every platform gets the signed copy; checks.json says so; --no-c2pa and a missing c2patool leave the video as it was', async () => {
    const dir = work();
    const env = { ...process.env, POPOST_OCR_CMD: '' };
    const tool = fakeTool(report());
    const r = await exportVideo(runPopost, env, { video: join(dir, 'final.mp4'), dir, platforms: ['tiktok', 'reels'], exec: tool.exec });
    expect(r.c2pa).toMatchObject({ signed: true, credentials: { ai: true } });
    for (const p of ['tiktok', 'reels']) expect(readFileSync(join(dir, 'export', p, `final-${p}.mp4`)).subarray(-11).toString()).toBe('C2PA-SIGNED');
    expect(r.shared?.find((c) => c.id === 'c2pa')).toMatchObject({ level: 'note' });
    expect(JSON.parse(readFileSync(join(dir, 'export', 'tiktok', 'checks.json'), 'utf8')).c2pa.signed).toBe(true);

    const plain = await exportVideo(runPopost, env, { video: join(dir, 'final.mp4'), dir, platforms: ['tiktok'], c2pa: false, exec: tool.exec });
    expect(plain.c2pa).toBeUndefined();
    expect(readFileSync(join(dir, 'export', 'tiktok', 'final-tiktok.mp4')).equals(readFileSync(join(dir, 'final.mp4')))).toBe(true);

    const none = await exportVideo(runPopost, env, { video: join(dir, 'final.mp4'), dir, platforms: ['tiktok'], exec: fakeTool(report(), { missing: true }).exec });
    expect(none.shared?.find((c) => c.id === 'c2pa')).toMatchObject({ level: 'warning' });
    expect(none.shared?.find((c) => c.id === 'c2pa')?.message).toContain('brew install c2patool');
  });

  it.skipIf(!hasC2patool)('with the real c2patool the exported file reads back as AI content', async () => {
    const dir = work();
    const r = await exportVideo(runPopost, { ...process.env, POPOST_OCR_CMD: '' }, { video: join(dir, 'final.mp4'), dir, platforms: ['shorts'] });
    expect(r.c2pa?.signed).toBe(true);
    const printed = execFileSync(process.env.RK_C2PATOOL || 'c2patool', [join(dir, 'export', 'shorts', 'final-shorts.mp4')]).toString();
    expect(readCredentials(JSON.parse(printed.slice(printed.indexOf('{'))))?.ai).toBe(true);
  });
});
