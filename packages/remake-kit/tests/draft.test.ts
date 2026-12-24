import { describe, expect, it } from 'vitest';
import { cleanLine, draftElements, needsFromDraft, overlayLines, parseReading, todosLeft } from '../src/draft';

const shot = (index: number, start: number, end: number, background: string, camera = 'static') => ({ index, start, end, background, camera: { kind: camera } });
const cue = (text: string, start: number, end: number, box: number[], size: number, samples: number, role = 'in-picture') => ({ text, start, end, box, size, samples, role });

/** A cut-down reading of the standard reference (muse_1.mp4): its captions and the app text that surrounds them. */
const reading = parseReading({
  measure: {
    source: { width: 1080, height: 1920, fps: 30, frames: 609 },
    shots: [shot(0, 0, 83, '#fcfcfc'), shot(1, 83, 184, '#fafafb'), shot(2, 184, 239, '#fcfcfc', 'unknown'), shot(3, 239, 277, '#e5e8e6', 'unknown'), shot(4, 277, 323, '#e4e2e0'), shot(5, 323, 430, '#cfcec9', 'unknown'), shot(6, 430, 606, '#fbfbfb'), shot(7, 606, 609, '#000000', 'unknown')],
    boundaries: [83, 184, 239, 277, 323, 430, 606].map((frame) => ({ frame, kind: 'cut', start: frame - 1, end: frame })),
  },
  text: {
    cues: [
      cue('ARECA', 0, 603, [0.258, 0.097, 0.478, 0.071], 0.069, 100, 'watermark'),
      cue('ARECA BOOKING PMS', 27, 81, [0.126, 0.433, 0.8, 0.054], 0.047, 9, 'label'),
      cue('presents', 27, 81, [0.135, 0.492, 0.34, 0.045], 0.042, 9),
      cue('drag & drop callendar,.o.', 87, 153, [0.103, 0.691, 0.894, 0.069], 0.069, 11, 'title'),
      cue('James Patterson', 183, 225, [0.43, 0.467, 0.298, 0.044], 0.042, 7),
      cue('private & shared', 189, 237, [0.111, 0.664, 0.612, 0.065], 0.063, 7, 'title'),
      cue('rooms in one view', 189, 237, [0.082, 0.721, 0.733, 0.063], 0.042, 8),
      cue('* Move this booking?', 225, 237, [0.024, 0.427, 0.39, 0.052], 0.052, 2, 'label'),
      cue('Elias Arroyo', 237, 297, [0.322, 0.4, 0.249, 0.07], 0.056, 10, 'caption'),
      cue('2-way OTA sync', 243, 279, [0.111, 0.663, 0.59, 0.115], 0.088, 6),
      cue('human support', 285, 321, [0.119, 0.701, 0.567, 0.052], 0.045, 6),
      cue('$ Move this booking?', 297, 321, [0.247, 0.367, 0.338, 0.08], 0.08, 4),
      cue('0% commision on', 327, 429, [0.114, 0.636, 0.653, 0.086], 0.048, 17),
      cue('booking engine', 327, 429, [0.118, 0.728, 0.57, 0.047], 0.045, 17),
      cue('Price will change for this move', 375, 411, [0.344, 0.488, 0.476, 0.098], 0.098, 6, 'caption'),
      cue('21 67F', 429, 435, [0.114, 0.417, 0.378, 0.07], 0.07, 1, 'caption'),
      cue('Starts from', 435, 609, [0.063, 0.406, 0.835, 0.092], 0.08, 29, 'title'),
      cue('€29/month', 435, 609, [0.079, 0.512, 0.836, 0.098], 0.094, 29, 'title'),
    ],
  },
  speech: { confirmed: true, kinds: ['fragments'] },
  shotFiles: new Map([[3, '- Most likely: a recording of a page or an app (26 small lines of text)'], [5, '- Most likely: a designed picture (a flat ground)']]),
  referenceMd: '- Length 20.30 s\n- Music: likely (a steady pulse)\n- Speech kind: fragments\n',
});

describe('overlayLines', () => {
  it('keeps the captions and leaves the app text, the watermark and one-off reads with the footage', () => {
    expect(overlayLines(reading).map((l) => [l.shot, cleanLine(l.text)])).toEqual([
      [0, 'ARECA BOOKING PMS'],
      [0, 'presents'],
      [1, 'drag & drop callendar'],
      [2, 'private & shared'],
      [2, 'rooms in one view'],
      [3, '2-way OTA sync'],
      [4, 'human support'],
      [5, '0% commision on'],
      [5, 'booking engine'],
      [6, 'Starts from'],
      [6, '€29/month'],
    ]);
  });

  it('cleans the stray marks OCR leaves after a line, and nothing else', () => {
    expect(cleanLine('drag & drop callendar,.o.')).toBe('drag & drop callendar');
    expect(cleanLine('Starts from')).toBe('Starts from');
    expect(cleanLine('€29/month')).toBe('€29/month');
    expect(cleanLine('0%  commision on')).toBe('0% commision on');
  });

  it('follows centred captions too', () => {
    const centred = parseReading({
      measure: { source: { width: 1080, height: 1920, fps: 30, frames: 90 }, shots: [shot(0, 0, 30, '#000'), shot(1, 30, 60, '#000'), shot(2, 60, 90, '#000')] },
      text: { cues: [
        cue('first line here', 0, 30, [0.25, 0.7, 0.5, 0.05], 0.05, 5),
        cue('a much longer second line', 30, 60, [0.1, 0.7, 0.8, 0.05], 0.05, 5),
        cue('third', 60, 90, [0.33, 0.7, 0.34, 0.05], 0.05, 5),
      ] },
    });
    expect(overlayLines(centred).map((l) => l.text)).toEqual(['first line here', 'a much longer second line', 'third']);
  });
});

describe('draftElements', () => {
  const draft = draftElements(reading) as { shots: Record<string, unknown>[] };

  it('writes one entry per shot with the measured times and changes', () => {
    expect(draft.shots).toHaveLength(8);
    expect(draft.shots[1]).toMatchObject({ shot: 2, time: [2.77, 6.13], transitionIn: { kind: 'cut' } });
    expect(draft.shots[0]).not.toHaveProperty('transitionIn');
  });

  it('prefills the caption lines and their box, labelled as prefilled', () => {
    const s3 = draft.shots[2] as { captions: { lines: string[] }; layers: { id: string; box: number[]; status: Record<string, unknown> }[] };
    expect(s3.captions.lines).toEqual(['private & shared', 'rooms in one view']);
    const cap = s3.layers.find((l) => l.id === 'captions');
    expect(cap?.box[1]).toBeCloseTo(0.654, 3);
    expect(JSON.stringify(cap?.status)).toContain('prefilled by rk');
  });

  it('trusts the measured kind of picture only on a still camera', () => {
    const kinds = draft.shots.map((s) => (s.layers as { role: string; kind: string }[]).find((l) => l.role === 'content')?.kind);
    // shots 4 and 6 are handheld close-ups the measurement mistook for a screen and a designed picture
    expect(kinds).toEqual(['footage', 'footage', 'footage', 'footage', 'footage', 'footage', 'footage', undefined]);
    const needs = needsFromDraft(reading, draft);
    expect(needs.shots.map((s) => s.need)).toEqual(['clip', 'clip', 'clip', 'clip', 'clip', 'clip', 'clip', 'scene']);
  });

  it('carries the notable lines of REFERENCE.md', () => {
    expect(reading.notes).toEqual(['Music: likely (a steady pulse)', 'Speech kind: fragments']);
  });
});

describe('todosLeft', () => {
  it('lists every TODO with its path, and nothing once the agent filled them', () => {
    const draft = draftElements(reading);
    const left = todosLeft(draft);
    expect(left.length).toBeGreaterThan(20);
    expect(left[0]).toMatch(/^shots\[0\]\.job: TODO/);
    expect(todosLeft({ shots: [{ job: 'hook: names the product', layers: [{ look: 'white bold sans' }] }] })).toEqual([]);
  });
  it('does not flag the word inside a sentence', () => {
    expect(todosLeft({ rebuild: 'Keep the TODO list on screen as the reference does' })).toEqual([]);
  });
});
