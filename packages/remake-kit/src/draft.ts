/**
 * Turns popost's reading of a reference (the files `popost video describe` writes) into a first draft of elements.json
 * and a one-page brief, so the agent starts from the measured facts and the caption lines instead of typing them.
 *
 * Everything prefilled is labelled `inferred` with a note "prefilled by rk": the agent still opens every picture and
 * corrects the draft before saving it as elements.json (what the frames show wins, as popost's own rules say).
 */
import type { ShotNeed, TemplateInfo } from './template';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const r2 = (n: number): number => Math.round(n * 100) / 100;

/** One line of on-screen text as popost's text reader keeps it (text.json `cues`). */
export interface Cue {
  readonly text: string;
  /** frames [start, end) of the reference */
  readonly start: number;
  readonly end: number;
  /** [x, y, w, h], fractions of the frame */
  readonly box: readonly number[];
  readonly size: number;
  readonly role: string;
  readonly samples: number;
}

export interface MeasuredShot {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly background?: string;
  readonly camera?: string;
}

export interface Reading {
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly shots: readonly MeasuredShot[];
  /** the kind of the change into each shot (boundaries), by shot index; shot 0 has none */
  readonly cuts: ReadonlyMap<number, { kind: string; frames: number }>;
  readonly cues: readonly Cue[];
  /** "Most likely: ..." of each shot's file, by shot index */
  readonly likely: ReadonlyMap<number, string>;
  readonly speechKinds: readonly string[];
  readonly speechConfirmed: boolean;
  /** notable lines of REFERENCE.md (Frame, Black bars, Music, Speech kind) */
  readonly notes: readonly string[];
}

export const parseReading = (files: { measure: unknown; text?: unknown; speech?: unknown; shotFiles?: ReadonlyMap<number, string>; referenceMd?: string }): Reading => {
  const m = isObj(files.measure) ? files.measure : {};
  const src = isObj(m.source) ? m.source : {};
  const shots = (Array.isArray(m.shots) ? m.shots : []).filter(isObj).map((s, i) => ({
    index: typeof s.index === 'number' ? s.index : i,
    start: Number(s.start) || 0,
    end: Number(s.end) || 0,
    background: typeof s.background === 'string' ? s.background : undefined,
    camera: isObj(s.camera) && typeof s.camera.kind === 'string' ? s.camera.kind : undefined,
  }));
  const cuts = new Map<number, { kind: string; frames: number }>();
  for (const b of (Array.isArray(m.boundaries) ? m.boundaries : []).filter(isObj)) {
    const at = Number(b.frame);
    const shot = shots.findIndex((s) => s.start === at);
    if (shot > 0) cuts.set(shot, { kind: String(b.kind ?? 'cut'), frames: Math.max(0, Number(b.end) - Number(b.start) - 1) });
  }
  const t = isObj(files.text) ? files.text : {};
  const cues = (Array.isArray(t.cues) ? t.cues : []).filter(isObj).map((c) => ({
    text: String(c.text ?? ''),
    start: Number(c.start) || 0,
    end: Number(c.end) || 0,
    box: Array.isArray(c.box) ? c.box.map(Number) : [0, 0, 0, 0],
    size: Number(c.size) || 0,
    role: String(c.role ?? ''),
    samples: Number(c.samples) || 0,
  }));
  const likely = new Map<number, string>();
  for (const [i, md] of files.shotFiles ?? []) {
    const line = /^- Most likely: ([^(\n]+)/m.exec(md);
    if (line?.[1]) likely.set(i, line[1].trim());
  }
  const sp = isObj(files.speech) ? files.speech : {};
  const notes = (files.referenceMd ?? '').split('\n').filter((l) => /^- (Frame|Black bars|Music|Speech kind|Speech):/.test(l)).map((l) => l.slice(2).trim());
  return {
    fps: Number(src.fps) || 30,
    width: Number(src.width) || 0,
    height: Number(src.height) || 0,
    frames: Number(src.frames) || (shots.at(-1)?.end ?? 0),
    shots,
    cuts,
    cues,
    likely,
    speechKinds: Array.isArray(sp.kinds) ? sp.kinds.map(String) : [],
    speechConfirmed: sp.confirmed === true,
    notes,
  };
};

/** OCR leaves stray marks after a line ("drag & drop callendar,.o."): drop a short tail after trailing punctuation. */
export const cleanLine = (s: string): string => s.replace(/\s*[,.;:]+[\w.]{0,2}\s*$/u, '').replace(/\s+/g, ' ').trim();

const LETTERS = /\p{L}.*\p{L}/u;

/**
 * The lines laid over the picture (captions, titles), told from text that belongs to the footage (an app's UI, a
 * screen): wide lines that stay for a good part of their shot, read at least twice, whose left edges (or centres) line
 * up across the video. Everything else stays with the footage.
 */
export const overlayLines = (reading: Reading): (Cue & { shot: number })[] => {
  // the shot a line overlaps most: the reader samples every few frames, so a line can start a few frames before its cut
  const overlap = (c: Cue, s: MeasuredShot) => Math.min(c.end, s.end) - Math.max(c.start, s.start);
  const shotOf = (c: Cue) => reading.shots.reduce((best, s, i) => (overlap(c, s) > overlap(c, reading.shots[best] as MeasuredShot) ? i : best), 0);
  const candidates = reading.cues
    .filter((c) => c.role !== 'watermark' && c.samples >= 2 && LETTERS.test(c.text))
    .filter((c) => (c.box[2] ?? 0) >= 0.3 && c.size >= 0.035 && (c.box[0] ?? 0) >= 0)
    .map((c) => ({ ...c, shot: shotOf(c) }))
    .filter((c) => {
      const s = reading.shots[c.shot];
      return !!s && (Math.min(c.end, s.end) - Math.max(c.start, s.start)) / Math.max(1, s.end - s.start) >= 0.4;
    });
  if (candidates.length < 3) return candidates;
  // Captions of one video share an alignment: keep the lines within 0.06 of the most common left edge or centre.
  const cluster = (key: (c: Cue) => number) => {
    let best: typeof candidates = [];
    for (const anchor of candidates) best = [candidates.filter((c) => Math.abs(key(c) - key(anchor)) <= 0.06), best].sort((a, b) => b.length - a.length)[0] as typeof candidates;
    return best;
  };
  const left = cluster((c) => c.box[0] ?? 0);
  const centre = cluster((c) => (c.box[0] ?? 0) + (c.box[2] ?? 0) / 2);
  return (left.length >= centre.length ? left : centre).sort((a, b) => a.start - b.start || (a.box[1] ?? 0) - (b.box[1] ?? 0));
};

const KIND_FROM_LIKELY: [RegExp, string][] = [
  [/recording of a page|recording of an app|screen/i, 'screen'],
  [/designed picture|title card|card/i, 'picture'],
  [/filmed|photographic|footage|camera/i, 'footage'],
];

const PREFILLED = 'prefilled by rk from the measurement; check it against the frames';

/** A first elements.json: one entry per shot with the measured facts and the caption lines, the rest left to the agent. */
export const draftElements = (reading: Reading): Json => {
  const lines = overlayLines(reading);
  const last = reading.shots.length - 1;
  const shots = reading.shots.map((s, i) => {
    const own = lines.filter((l) => l.shot === i);
    const flat = !!s.background && s.end - s.start <= Math.round(reading.fps * 0.2) && i === last;
    const guess = reading.likely.get(i);
    // the measured guess of the kind of picture is trusted only when the frames registered as a still camera: on a
    // handheld close-up (camera unknown) it calls filmed footage "a recording of a page" or "a designed picture"
    const kind = (guess && s.camera === 'static' && KIND_FROM_LIKELY.find(([re]) => re.test(guess))?.[1]) || 'footage';
    const layers: Json[] = [
      { id: 'ground', kind: 'ground', box: [0, 0, 1, 1], look: `flat ${s.background ?? 'unknown colour'}`, role: 'design', status: { look: 'measured' } },
    ];
    if (!flat) {
      layers.push({
        id: kind === 'screen' ? 'screen' : 'main',
        kind,
        box: [0, 0, 1, 1],
        look: `TODO: what the frames show (material, light, framing)${guess ? ` [the measurement says: ${guess}]` : ''}`,
        content: 'TODO: what it shows',
        role: 'content',
        status: { box: { status: 'unknown', note: 'TODO: the box of the picture (a frame or a band around it?)' }, look: 'unknown', content: 'unknown' },
      });
    }
    if (own.length) {
      const x0 = Math.min(...own.map((l) => l.box[0] ?? 0));
      const y0 = Math.min(...own.map((l) => l.box[1] ?? 0));
      const x1 = Math.max(...own.map((l) => (l.box[0] ?? 0) + (l.box[2] ?? 0)));
      const y1 = Math.max(...own.map((l) => (l.box[1] ?? 0) + (l.box[3] ?? 0)));
      const pad = 0.01;
      layers.push({
        id: 'captions',
        kind: 'caption',
        box: [r3(Math.max(0, x0 - pad)), r3(Math.max(0, y0 - pad)), r3(Math.min(1, x1 - x0 + 2 * pad)), r3(Math.min(1, y1 - y0 + 2 * pad))],
        look: 'TODO: colour, weight, outline or plate, alignment',
        content: own.map((l) => cleanLine(l.text)).join(' / '),
        role: 'design',
        enters: `on screen from ${r2(Math.min(...own.map((l) => l.start)) / reading.fps)} s (TODO: how it comes on)`,
        status: { box: { status: 'inferred', note: PREFILLED }, look: 'unknown', content: { status: 'inferred', note: PREFILLED } },
      });
    }
    const cut = reading.cuts.get(i);
    return {
      shot: i + 1,
      time: [r2(s.start / reading.fps), r2(s.end / reading.fps)],
      job: 'TODO: what the shot does in the story',
      layout: 'TODO: the kind of picture, in generic words',
      ...(i > 0 ? { transitionIn: { kind: cut?.kind ?? 'cut', ...(cut && cut.frames > 0 ? { seconds: r2(cut.frames / reading.fps) } : {}), status: { kind: 'measured' } } } : {}),
      layers,
      captions: {
        base: 'TODO',
        highlight: 'none',
        reveal: 'TODO: at once, word by word, letter by letter, or an effect of its own',
        lines: own.map((l) => cleanLine(l.text)),
      },
      emphasis: [],
      rebuild: 'TODO',
      status: { time: 'measured', job: 'unknown', layout: 'unknown', captions: { status: 'inferred', note: PREFILLED }, emphasis: 'unknown' },
    };
  });
  return { shots, unrecovered: [] };
};

/** What each shot's picture comes from, from the draft (the same rule as a saved template), for an early quote. */
export const needsFromDraft = (reading: Reading, draft: Json): TemplateInfo => {
  const shots = (Array.isArray(draft.shots) ? draft.shots : []).filter(isObj);
  const list: ShotNeed[] = reading.shots.map((s, i) => {
    const layers = (Array.isArray(shots[i]?.layers) ? (shots[i]?.layers as unknown[]) : []).filter(isObj);
    const kinds = layers.filter((l) => l.role === 'content').map((l) => String(l.kind));
    const need: ShotNeed['need'] = kinds.some((k) => ['footage', 'person', 'product'].includes(k)) ? 'clip' : kinds.includes('screen') ? 'capture' : 'scene';
    return { index: i, frames: s.end - s.start, seconds: (s.end - s.start) / reading.fps, need, why: `draft: ${kinds.join(', ') || 'ground only'}` };
  });
  return { canvas: { width: reading.width, height: reading.height, fps: reading.fps }, frames: reading.frames, shots: list };
};

/** Every string still starting with TODO in an elements file, with its path: what the agent has not looked at yet. */
export const todosLeft = (json: unknown, path = ''): string[] => {
  if (typeof json === 'string') return /^\s*TODO\b/.test(json) ? [`${path}: ${json.length > 90 ? `${json.slice(0, 87)}...` : json}`] : [];
  if (Array.isArray(json)) return json.flatMap((v, i) => todosLeft(v, `${path}[${i}]`));
  if (isObj(json)) return Object.entries(json).flatMap(([k, v]) => todosLeft(v, path ? `${path}.${k}` : k));
  return [];
};
