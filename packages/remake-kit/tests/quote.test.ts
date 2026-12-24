import { describe, expect, it } from 'vitest';
import { clipCredits, clipsPerRun, clipsPerShot, formatQuote, parseModels, quote, quoteWith, sameSetting } from '../src/quote';
import { parseTemplate, shotNeed } from '../src/template';
import type { Runner } from '../src/popost';
import { mini, modelsJson, museTemplate } from './fixtures';

describe('what a shot needs', () => {
  it('reads the content layers first: filmed → clip, screen → capture, others → scene', () => {
    expect(museTemplate.shots.map((s) => s.need)).toEqual(['clip', 'capture', 'clip', 'clip', 'clip', 'clip', 'clip', 'scene']);
  });
  it('falls back on the measured source without a reading, and never re-makes a dropped end card', () => {
    expect(shotNeed({ source: 'footage' }).need).toBe('clip');
    expect(shotNeed({ source: 'picture' }).need).toBe('scene');
    expect(shotNeed({ source: 'footage', elements: { drop: 'the platform end card', content: [{ kind: 'footage' }] } }).need).toBe('scene');
  });
  it('refuses a file that is no template', () => {
    expect(() => parseTemplate({ shots: [] })).toThrow(/not a popost template/);
  });
});

describe('rk quote', () => {
  it('keeps only models priced per second, cheapest resolution first', () => {
    const models = parseModels(modelsJson);
    expect(models.map((m) => m.id)).toEqual(['seedance-2-mini', 'seedance-2']);
    expect(models[1]?.prices.map((p) => p.resolution)).toEqual(['480p', '720p', '1080p']);
  });

  it('premium: one clip per filmed shot, each at least the model minimum', () => {
    const clips = clipsPerShot(museTemplate.shots, mini);
    expect(clips.map((c) => c.seconds)).toEqual([4, 4, 4, 4, 4, 6]);
    expect(clips.map((c) => c.shots)).toEqual([[0], [2], [3], [4], [5], [6]]);
  });

  it('budget: consecutive filmed shots of one setting share a clip the model can make in one call', () => {
    const clips = clipsPerRun(museTemplate.shots, mini);
    // shot 1 alone (the screen recording breaks the run), the tablet shots 3-6 together (8.2 s), the laptop shot 7 alone
    expect(clips.map((c) => c.shots)).toEqual([[0], [2, 3, 4, 5], [6]]);
    expect(clips.map((c) => c.seconds)).toEqual([4, 9, 6]);
  });

  it('tells settings apart by the words of their layouts', () => {
    expect(sameSetting('the brand band above a filmed close-up of a tablet', 'the brand band above a filmed close-up of a tablet')).toBe(true);
    expect(sameSetting('the brand band above a filmed close-up of a tablet', 'the brand band above the filmed laptop footage of shot 1 with a large centred offer')).toBe(false);
    expect(sameSetting(undefined, 'anything')).toBe(true);
  });

  it('rounds each clip up to whole credits, as popost.ai prices it (checked against its quotes: 17, 37, 25 for 79)', () => {
    expect(clipCredits(4, 4.1)).toBe(17);
    expect(clipCredits(9, 4.1)).toBe(37);
    expect(clipCredits(6, 4.1)).toBe(25);
    expect(clipCredits(5, 4)).toBe(20);
  });

  it('splits a run longer than the model maximum', () => {
    const long = parseTemplate({ canvas: { width: 1080, height: 1920, fps: 30 }, shots: [300, 300, 300].map((frames) => ({ frames, source: 'footage' })) });
    expect(clipsPerRun(long.shots, mini).map((c) => c.shots)).toEqual([[0], [1], [2]]);
  });

  it('prices three tiers from the live list, with the balance', () => {
    const q = quote(museTemplate, parseModels(modelsJson), { balance: 0 });
    expect(q.model.id).toBe('seedance-2-mini');
    expect(q.shots).toEqual({ clip: 6, capture: 1, scene: 1 });
    expect(q.tiers.map((t) => [t.tier, t.resolution, t.seconds, t.credits])).toEqual([
      ['free', undefined, 0, 0],
      ['budget', '480p', 19, 79],
      ['premium', '720p', 26, 234],
    ]);
    const text = formatQuote(q, museTemplate);
    expect(text).toContain('Tiết kiệm: 79 credits');
    expect(text).toContain('clip 9 s cho cảnh 3, 4, 5, 6 (hiện 8.2 s): 37 credits');
    expect(text).toContain('số dư: 0 credits');
  });

  it('uses the model the user named, and says when it does not exist', () => {
    const q = quote(museTemplate, parseModels(modelsJson), { model: 'seedance-2' });
    expect(q.tiers[2]).toMatchObject({ resolution: '1080p', perSecond: 96.7 });
    expect(() => quote(museTemplate, parseModels(modelsJson), { model: 'nope' })).toThrow(/no model 'nope'/);
  });

  it('asks popost for the models and the balance, and charges nothing', async () => {
    const calls: string[] = [];
    const run: Runner = async (args) => {
      calls.push(args.join(' '));
      if (args[0] === 'account') return { code: 0, stdout: '', stderr: '', json: { ok: true, credits: { balance: 12 } } };
      return { code: 0, stdout: '', stderr: '', json: modelsJson };
    };
    const q = await quoteWith(run, {}, museTemplate);
    expect(q.balance).toBe(12);
    expect(calls.sort()).toEqual(['account', 'video generate --models']);
  });
});
