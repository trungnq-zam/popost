import type { ModelInfo } from '../src/quote';
import { parseTemplate } from '../src/template';

/** The shape of the standard reference's template (muse_1.mp4): 8 shots, filmed shots, one screen recording, a tail. */
const footage = (layout: string) => ({ layout, design: [], content: [{ id: 'footage', kind: 'footage' }] });
export const museTemplate = parseTemplate({
  canvas: { width: 1080, height: 1920, fps: 30 },
  frames: 609,
  shots: [
    { frames: 83, source: 'picture', elements: footage('laptop') },
    { frames: 101, source: 'picture', elements: { layout: 'screen recording', content: [{ kind: 'screen' }] } },
    { frames: 55, source: 'footage', elements: footage('tablet 1') },
    { frames: 38, source: 'footage', elements: footage('tablet 2') },
    { frames: 46, source: 'picture', elements: footage('tablet 3') },
    { frames: 107, source: 'picture', elements: footage('tablet 4') },
    { frames: 176, source: 'picture', elements: footage('laptop again') },
    { frames: 3, source: 'colour', elements: { layout: 'black tail', content: [] } },
  ],
});

/** As popost video generate --models lists the default model (prices of 2026-12-24; rk never hard-codes them). */
export const modelsJson = {
  ok: true,
  models: [
    { id: 'seedance-2-mini', label: 'Seedance 2 Mini', default: true, seconds: { min: 4, max: 15 }, credits: { unit: 'second', perResolution: { '480p': 4.1, '720p': 8.9 } } },
    { id: 'seedance-2', label: 'Seedance 2', seconds: { min: 4, max: 15 }, credits: { unit: 'second', perResolution: { '480p': 17.3, '720p': 38.7, '1080p': 96.7 } } },
    { id: 'per-picture', label: 'An image model', credits: { unit: 'picture', perResolution: { '1k': 3 } } },
  ],
};

export const mini: ModelInfo = { id: 'seedance-2-mini', isDefault: true, min: 4, max: 15, prices: [{ resolution: '480p', perSecond: 4.1 }, { resolution: '720p', perSecond: 8.9 }] };
