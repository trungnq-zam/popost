#!/usr/bin/env node
// A stand-in generator for POPOST_GEN_CMD, for tests and dry runs only: it never calls a model and costs nothing.
// It answers the popost generator contract (skills/popost/references/own-services.md, "Clips and pictures for a video"):
//   gen-fake.mjs video|image <request.json> <out-file>
// A clip is a solid colour (from the request's prompt) of the asked length and aspect at 24 fps; a picture is one frame.
// A request with "priceOnly": true is answered with a confirm of its price and exit code 3, as a priced generator does.
// It prints one JSON line {"credits": <price>} on success. The price is 0, or RK_FAKE_CREDITS (credits a second of clip,
// for rehearsing a budget: nothing is paid to anyone); with RK_FAKE_LEDGER every clip made is added to that file as one
// JSON line {file, credits, at}, so a rehearsal can show that nothing was made, or counted, twice.
// ffmpeg comes from POPOST_FFMPEG or the PATH.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';

const [kind, requestFile, out] = process.argv.slice(2);
if (!['video', 'image'].includes(kind) || !requestFile || !out) {
  process.stderr.write('usage: gen-fake.mjs video|image <request.json> <out-file>\n');
  process.exit(2);
}
const req = JSON.parse(readFileSync(requestFile, 'utf8'));
const perSecond = Number(process.env.RK_FAKE_CREDITS) > 0 ? Number(process.env.RK_FAKE_CREDITS) : 0;
const price = kind === 'video' ? Math.round(perSecond * Number(req.seconds ?? 5) * 100) / 100 : 0;
if (req.priceOnly) {
  process.stdout.write(`${JSON.stringify({ confirm: { credits: price, model: 'gen-fake', seconds: req.seconds ?? 5 } })}\n`);
  process.exit(3);
}
const [aw, ah] = String(req.aspect ?? '9:16').split(':').map(Number);
const width = 720;
const height = Math.round((width * (ah || 16)) / (aw || 9) / 2) * 2;
const colour = createHash('sha256').update(String(req.prompt ?? '')).digest('hex').slice(0, 6);
const ffmpeg = process.env.POPOST_FFMPEG || 'ffmpeg';
const base = ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x${colour}:s=${width}x${height}:r=24:d=${Number(req.seconds ?? 5)}`];
try {
  if (kind === 'video') execFileSync(ffmpeg, [...base, '-pix_fmt', 'yuv420p', out]);
  else execFileSync(ffmpeg, [...base, '-frames:v', '1', out]);
} catch (e) {
  process.stderr.write(`gen-fake: ffmpeg failed: ${e.message.split('\n')[0]}\n`);
  process.exit(1);
}
if (process.env.RK_FAKE_LEDGER) appendFileSync(process.env.RK_FAKE_LEDGER, `${JSON.stringify({ file: out, credits: price, at: new Date().toISOString() })}\n`);
process.stdout.write(`${JSON.stringify({ credits: price })}\n`);
