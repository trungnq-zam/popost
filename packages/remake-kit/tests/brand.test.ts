import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBrand, BRAND_TEMPLATE, brandApply, brandInit, brandProblems, sceneSlots } from '../src/brand';
import type { Runner } from '../src/popost';

describe('brand.json', () => {
  it('refuses the template until it is filled, and checks colours and the logo file', () => {
    expect(brandProblems(BRAND_TEMPLATE).length).toBeGreaterThan(0);
    expect(brandProblems({ name: 'AI 101', captions: { color: '#fff' } })).toEqual(['captions.color: màu dạng #rrggbb']);
    const project = mkdtempSync(join(tmpdir(), 'rk-brand-'));
    expect(brandProblems({ name: 'AI 101', logo: 'assets/brand/logo.png' }, project)).toEqual(['logo: không có file project/assets/brand/logo.png']);
    expect(brandProblems({ name: 'AI 101', tagline: 'DÙNG AI CHO ĐÚNG', captions: { color: '#ffffff', outline: '#111111' }, fonts: ['latin-be-vietnam-pro'] })).toEqual([]);
  });

  it('reads the slots of a scene', () => {
    expect([...sceneSlots('<div data-slot="brand">A</div><img data-slot="logo" src="x.png"><span data-slot = "burstAt">0</span>')]).toEqual(['brand', 'logo', 'burstAt']);
  });

  it('writes the brand into scene and overlay slots that exist, the logo relative to the scene, and the caption colours', () => {
    const scenes: Record<string, string> = {
      'scenes/overlay.html': '<div data-slot="brand"></div><div data-slot="tagline"></div><span data-slot="burstAt">0.1</span>',
      'scenes/end.html': '<img data-slot="logo"><div data-slot="cta"></div>',
      'scenes/plain.html': '<div>no places</div>',
    };
    const { fill, set } = applyBrand(
      { shots: [{ footage: 'a.mp4', overlay: { scene: 'scenes/overlay.html', slots: { burstAt: '0.78' } } }, { scene: 'scenes/end.html' }, { scene: 'scenes/plain.html' }], captions: ['x'] },
      { name: 'AI 101', tagline: 'DÙNG AI CHO ĐÚNG', cta: 'Lưu lại', logo: 'assets/brand/logo.png', captions: { color: '#ffffff', outline: '#111111' } },
      (p) => scenes[p],
    );
    const shots = fill.shots as Record<string, Record<string, unknown>>[];
    expect(shots[0]?.overlay).toEqual({ scene: 'scenes/overlay.html', slots: { burstAt: '0.78', brand: 'AI 101', tagline: 'DÙNG AI CHO ĐÚNG' } });
    expect(shots[1]?.slots).toEqual({ cta: 'Lưu lại', logo: '../assets/brand/logo.png' });
    expect(shots[2]).toEqual({ scene: 'scenes/plain.html' });
    expect(fill).toMatchObject({ captionColor: '#ffffff', captionOutline: '#111111' });
    expect(set).toContain('cảnh 2: logo');
  });

  it('init writes the template once; apply keeps a copy of the fill and installs the fonts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-brand-'));
    brandInit(dir);
    expect(JSON.parse(readFileSync(join(dir, 'brand.json'), 'utf8'))).toEqual(BRAND_TEMPLATE);
    writeFileSync(join(dir, 'brand.json'), JSON.stringify({ name: 'AI 101', fonts: ['latin-inter'] }));
    brandInit(dir);
    expect(JSON.parse(readFileSync(join(dir, 'brand.json'), 'utf8')).name).toBe('AI 101');
    mkdirSync(join(dir, 'project/scenes'), { recursive: true });
    writeFileSync(join(dir, 'project/scenes/s.html'), '<div data-slot="brand"></div>');
    writeFileSync(join(dir, 'fill.json'), JSON.stringify({ shots: [{ scene: 'scenes/s.html' }], captions: [] }));
    const calls: string[] = [];
    const run: Runner = async (args) => (calls.push(args.join(' ')), { code: 0, stdout: '', stderr: '', json: { ok: true } });
    const r = await brandApply(run, {}, dir);
    expect(r.ok).toBe(true);
    expect(existsSync(join(dir, 'fill.json.bak'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'fill.json'), 'utf8')).shots[0].slots).toEqual({ brand: 'AI 101' });
    expect(calls).toEqual([`video scene font ${join(dir, 'project')} --roles latin-inter`]);
  });
});
