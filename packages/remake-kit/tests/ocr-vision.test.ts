import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { popostCommand } from '../src/popost';
import { hasPopost, norm, visionOcr } from './helpers';

// The picture is drawn here (an HTML page captured by popost in Chrome), so no binary fixture is committed.
describe.skipIf(process.platform !== 'darwin' || !hasPopost())('ocr-vision adapter', () => {
  it('reads English and Vietnamese lines with boxes as fractions of the frame, in the popost contract', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-ocr-'));
    const page = join(dir, 'page.html');
    writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:1080px;height:1920px;background:#fff;font-family:Helvetica,Arial,sans-serif}
      p{position:absolute;left:80px;margin:0;font-size:84px;font-weight:700;color:#111}</style></head>
      <body><p style="top:300px">REMAKE KIT</p><p style="top:1300px">kiểm chứng số liệu</p></body></html>`);
    const png = join(dir, 'page.png');
    const [cmd, ...pre] = popostCommand();
    execFileSync(cmd as string, [...pre, 'video', 'capture', `file://${page}`, '--size', '1080x1920', '--still', png], { stdio: 'ignore' });

    const list = join(dir, 'list.json');
    const out = join(dir, 'out.json');
    writeFileSync(list, JSON.stringify([{ frame: 7, file: png }]));
    execFileSync(visionOcr(), [list, out]);
    const result = JSON.parse(readFileSync(out, 'utf8')) as { frame: number; lines: { text: string; confidence: number; box: number[] }[] }[];

    expect(result).toHaveLength(1);
    expect(result[0]?.frame).toBe(7);
    const lines = result[0]?.lines ?? [];
    const en = lines.find((l) => norm(l.text) === 'remake kit');
    expect(en).toBeDefined();
    // top left corner as a fraction: the line starts 80 px in and about 300 px down of 1080x1920
    expect(en?.box[0]).toBeGreaterThan(0.05);
    expect(en?.box[0]).toBeLessThan(0.1);
    expect(en?.box[1]).toBeGreaterThan(0.14);
    expect(en?.box[1]).toBeLessThan(0.2);
    expect(lines.some((l) => norm(l.text).includes('kiểm chứng'))).toBe(true);
  });

  it('fails with one sentence on stderr for a file it cannot open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-ocr-'));
    const list = join(dir, 'list.json');
    writeFileSync(list, JSON.stringify([{ frame: 1, file: join(dir, 'missing.jpg') }]));
    let stderr = '';
    try {
      execFileSync(visionOcr(), [list, join(dir, 'out.json')], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      stderr = String((e as { stderr?: Buffer }).stderr ?? '');
    }
    expect(stderr).toContain('cannot open');
  });
});
