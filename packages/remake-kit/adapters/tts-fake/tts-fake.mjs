#!/usr/bin/env node
// A stand-in speaker for POPOST_TTS_CMD, for tests and rehearsals only: it never calls a speech service and costs nothing.
// It answers the popost text-to-speech contract (skills/popost/references/own-services.md, "Text to speech"):
//   tts-fake.mjs <text.txt> <out.wav> [voice] [speed]
// The "voice" is a soft tone whose length follows the text (about 14 Latin or 5 CJK characters a second, divided by the
// speed), and <out.wav>.words.json gives each word (each CJK character) an even share of it, so popost times the captions
// without a transcriber. ffmpeg comes from POPOST_FFMPEG or the PATH.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const [textFile, out, , speedArg] = process.argv.slice(2);
if (!textFile || !out) {
  process.stderr.write('usage: tts-fake.mjs <text.txt> <out.wav> [voice] [speed]\n');
  process.exit(2);
}
const text = readFileSync(textFile, 'utf8').trim();
const speed = Number(speedArg) > 0 ? Number(speedArg) : 1;
const cjk = /[぀-ヿ㐀-鿿가-힯]/;
const words = text.split(/\s+/).flatMap((w) => (cjk.test(w) ? [...w].filter((c) => !/[\p{P}\s]/u.test(c)) : [w])).filter(Boolean);
const chars = [...text].reduce((n, c) => n + (cjk.test(c) ? 2.8 : 1), 0);
const seconds = Math.max(0.6, Math.round((chars / 14 / speed) * 100) / 100);
const ffmpeg = process.env.POPOST_FFMPEG || 'ffmpeg';
try {
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=24000:duration=${seconds}`, '-af', 'volume=0.05', '-ac', '1', out]);
} catch (e) {
  process.stderr.write(`tts-fake: ffmpeg failed: ${e.message.split('\n')[0]}\n`);
  process.exit(1);
}
const step = seconds / Math.max(1, words.length);
writeFileSync(`${out}.words.json`, JSON.stringify({ words: words.map((w, i) => ({ text: (i && !cjk.test(w) ? ' ' : '') + w, start: Math.round(i * step * 1000) / 1000, end: Math.round((i + 1) * step * 1000) / 1000 })) }));
