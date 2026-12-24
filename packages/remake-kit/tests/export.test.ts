import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportVideo, leftoverWords, PRESETS, postMarkdown, referenceWords, safeArea, srtFromProject, unsafeLines, type TextCue } from '../src/export';
import { popostCommand, runPopost } from '../src/popost';
import { hasMediaTools, hasPopost } from './helpers';

const cue = (text: string, box: number[], samples = 5, start = 0, end = 60): TextCue => ({ text, box, samples, start, end });
const preset = (id: string) => PRESETS.find((p) => p.id === id) as (typeof PRESETS)[number];

describe('safe areas', () => {
  it('turns the margins of a 1080x1920 frame into fractions', () => {
    const [x, y, w, h] = safeArea([108, 120, 320, 60]);
    expect(x).toBeCloseTo(60 / 1080, 5);
    expect(y).toBeCloseTo(108 / 1920, 5);
    expect(w).toBeCloseTo(900 / 1080, 5);
    expect(h).toBeCloseTo(1492 / 1920, 5);
  });

  it('names the lines the interface would cover, and on which side', () => {
    const tiktok = safeArea(preset('tiktok').safe);
    const hits = unsafeLines([
      cue('a caption inside', [0.1, 0.6, 0.7, 0.05]),
      cue('a line under the caption bar', [0.1, 0.88, 0.6, 0.04]),
      cue('a line under the buttons', [0.3, 0.6, 0.65, 0.04]),
      cue('read once', [0.1, 0.9, 0.5, 0.04], 1),
      cue('12', [0.1, 0.9, 0.1, 0.04]),
    ], tiktok, 30);
    expect(hits.map((h) => h.message)).toEqual([
      '"a line under the caption bar" (0.0–2.0 s) lấn vùng giao diện phía dưới',
      '"a line under the buttons" (0.0–2.0 s) lấn vùng giao diện phía phải',
    ]);
    // a logo in the top band is fine on TikTok, not under the profile row of Reels
    const logo = cue('AI 101', [0.26, 0.1, 0.47, 0.065]);
    expect(unsafeLines([logo], tiktok, 30)).toEqual([]);
    expect(unsafeLines([logo], safeArea(preset('reels').safe), 30)[0]?.message).toContain('phía trên');
  });
});

describe('captions as SubRip', () => {
  it('times each cue from its segment, keeps line breaks, sorts and skips empty cues', () => {
    const srt = srtFromProject({
      canvas: { fps: 30 },
      segments: [{ id: 'shot-01', frames: 83 }, { id: 'shot-02', frames: 101 }],
      tracks: [
        { type: 'audio' },
        { type: 'caption', cues: [
          { text: 'second', during: { segment: 'shot-02', from: 4, to: 70 } },
          { text: 'AI 101 giới thiệu', during: { segment: 'shot-01', from: 27, to: 81 } },
          { text: '', during: { segment: 'shot-01', from: 0, to: 10 } },
          { text: 'đủ bối cảnh,\nđúng nhiệm vụ', during: { segment: 'shot-02', from: 90, to: 100 } },
        ] },
      ],
    });
    expect(srt).toBe('1\n00:00:00,900 --> 00:00:02,700\nAI 101 giới thiệu\n\n2\n00:00:02,900 --> 00:00:05,100\nsecond\n\n3\n00:00:05,767 --> 00:00:06,100\nđủ bối cảnh,\nđúng nhiệm vụ\n');
  });
});

describe('rights', () => {
  it('collects the distinctive words of the reference and finds them on the remake', () => {
    const words = referenceWords(
      { cues: [{ text: 'ARECA', role: 'watermark' }, { text: 'Jonas Bell', role: 'in-picture' }] },
      { shots: [{ captions: { lines: ['drag & drop calendar', 'Starts from'] }, layers: [{ kind: 'title', content: 'the brand name (ARECA over BOOKING)' }] }] },
    );
    expect(words.has('areca')).toBe(true);
    expect(words.has('calendar')).toBe(true);
    expect(words.has('booking')).toBe(true);
    expect(words.has('jonas')).toBe(false); // text inside the old footage is not the reference's own mark
    expect(words.has('from')).toBe(false);
    expect(words.has('drop')).toBe(true);
    expect(leftoverWords([cue('AI 101', [0, 0, 1, 1]), cue('calendar app', [0, 0, 1, 1]), cue('ARECA', [0, 0, 1, 1], 1)], words)).toEqual(['calendar']);
  });

  it('writes the checks into post.md with the post fields left to write', () => {
    const md = postMarkdown(preset('shorts'), [{ level: 'warning', id: 'music', message: 'nhạc là nhạc gốc' }], 20.3);
    expect(md).toContain('# Đăng lên YouTube Shorts');
    expect(md).toContain('- [cần xem] nhạc là nhạc gốc');
    expect(md).toContain('- Hashtag: TODO');
  });
});

describe.skipIf(!hasPopost() || !hasMediaTools())('rk export on a drawn video', () => {
  it('writes a folder per platform and names the line the TikTok caption bar would cover', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-export-'));
    const page = join(dir, 'page.html');
    writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:540px;height:960px;overflow:hidden;background:#1d3557;font-family:Helvetica,Arial,sans-serif}
      p{position:absolute;left:40px;margin:0;font-size:40px;font-weight:700;color:#fff}</style></head>
      <body><p style="top:500px">safe caption here</p><p style="top:860px">covered by the bar</p></body></html>`);
    writeFileSync(join(dir, 'plan.json'), JSON.stringify([{ hold: 90 }]));
    const [cmd, ...pre] = popostCommand();
    execFileSync(cmd as string, [...pre, 'video', 'capture', `file://${page}`, '--size', '540x960', '--fps', '30', '--plan', join(dir, 'plan.json'), '--out', join(dir, 'final.mp4')], { stdio: 'ignore' });

    const r = await exportVideo(runPopost, process.env, { video: join(dir, 'final.mp4'), dir, platforms: ['tiktok', 'shorts'] });
    expect(r.error).toBeUndefined();
    expect(r.platforms?.map((p) => p.platform)).toEqual(['tiktok', 'shorts']);
    for (const f of ['final-tiktok.mp4', 'cover.jpg', 'post.md', 'checks.json']) expect(existsSync(join(dir, 'export/tiktok', f))).toBe(true);
    expect(r.shared?.map((c) => c.id)).toContain('resolution'); // 540x960 is under 1080x1920
    const checks = JSON.parse(readFileSync(join(dir, 'export/tiktok/checks.json'), 'utf8')) as { checks: { id: string; message: string }[] };
    if (process.platform === 'darwin') {
      const safe = checks.checks.filter((c) => c.id === 'safe-area').map((c) => c.message);
      expect(safe.some((m) => m.includes('covered by the bar') && m.includes('dưới'))).toBe(true);
      expect(safe.some((m) => m.includes('safe caption here'))).toBe(false);
    }
  });
});
