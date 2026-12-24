/**
 * Reads a saved popost template (template.json, written by `popost video template save`) into what rk needs: each
 * shot's length and what its picture has to come from. The template is popost's public output; rk only reads it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where a shot's picture comes from in a remake. */
export type Need =
  /** filmed material (footage, a person, a product in use): a generated clip, or the user's own footage */
  | 'clip'
  /** a recording of a screen or an app: a captured page, free */
  | 'capture'
  /** designed: a scene, a card, a colour, free */
  | 'scene';

export interface ShotNeed {
  /** 0-based, as fill.json counts shots */
  readonly index: number;
  readonly frames: number;
  readonly seconds: number;
  readonly need: Need;
  /** why: the layer kinds the reading saw, or the measured source when the reading has none */
  readonly why: string;
  readonly layout?: string;
}

export interface TemplateInfo {
  readonly canvas: { readonly width: number; readonly height: number; readonly fps: number };
  readonly frames: number;
  readonly shots: readonly ShotNeed[];
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObj) : []);

const FILMED = new Set(['footage', 'person', 'product']);

/** The need of one shot: the content layers of the reading (elements.json) first, the measured source otherwise. */
export const shotNeed = (shot: Json): { need: Need; why: string; layout?: string } => {
  const el = isObj(shot.elements) ? shot.elements : undefined;
  const layout = typeof el?.layout === 'string' ? el.layout : undefined;
  if (el && typeof el.drop === 'string') return { need: 'scene', why: 'dropped: the platform end card', layout };
  if (el) {
    const kinds = list(el.content).map((l) => String(l.kind));
    if (kinds.some((k) => FILMED.has(k))) return { need: 'clip', why: `content: ${kinds.join(', ')}`, layout };
    if (kinds.includes('screen')) return { need: 'capture', why: `content: ${kinds.join(', ')}`, layout };
    if (kinds.length) return { need: 'scene', why: `content: ${kinds.join(', ')}`, layout };
  }
  const source = String(shot.source ?? 'unknown');
  if (source === 'footage') return { need: 'clip', why: 'measured source: footage (no reading of the layers)', layout };
  return { need: 'scene', why: `measured source: ${source} (no reading of the layers)`, layout };
};

export const parseTemplate = (tpl: unknown): TemplateInfo => {
  if (!isObj(tpl) || !isObj(tpl.canvas) || !Array.isArray(tpl.shots)) throw new Error('not a popost template.json (no canvas or shots)');
  const c = tpl.canvas;
  const canvas = { width: Number(c.width), height: Number(c.height), fps: Number(c.fps) || 30 };
  const shots = list(tpl.shots).map((s, index) => {
    const frames = Number(s.frames) || 0;
    return { index, frames, seconds: frames / canvas.fps, ...shotNeed(s) };
  });
  return { canvas, frames: Number(tpl.frames) || shots.reduce((n, s) => n + s.frames, 0), shots };
};

export const readTemplate = (dir: string): TemplateInfo =>
  parseTemplate(JSON.parse(readFileSync(join(dir, 'template.json'), 'utf8')) as unknown);
