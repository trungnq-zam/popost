/**
 * The brand kit (P1-3). `brand.json` in the work directory holds what every remake of one brand shares: its name,
 * tagline, call to action, logo, caption colours and fonts. `rk brand apply` writes them into fill.json: the slots of
 * every scene and overlay whose HTML has a place for them (`data-slot="brand"`, `tagline`, `cta`, `logo` on an
 * `<img>`), the caption colours, and installs the fonts. Change the brand by editing one file, never the scenes.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { todosLeft } from './draft';
import type { Runner } from './popost';

export interface Brand {
  readonly name: string;
  readonly tagline?: string;
  readonly cta?: string;
  /** a picture of the project, relative to project/ (assets/brand/logo.png) */
  readonly logo?: string;
  readonly captions?: { readonly color?: string; readonly outline?: string };
  /** font roles of the popost library (popost font list) */
  readonly fonts?: readonly string[];
}

export const BRAND_TEMPLATE = {
  name: 'TODO: the brand name as it is written on screen',
  tagline: 'TODO: a short line under the name, or remove this field',
  cta: 'TODO: the call to action, or remove this field',
  logo: 'TODO: assets/brand/logo.png (a picture inside project/), or remove this field',
  captions: { color: '#ffffff', outline: '#111111' },
  fonts: ['latin-be-vietnam-pro'],
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const HEX = /^#[0-9a-f]{6}$/i;

/** Problems of a brand file; empty when it can be applied. */
export const brandProblems = (b: unknown, project?: string): string[] => {
  if (!isObj(b)) return ['brand.json không phải một object JSON'];
  const out = todosLeft(b);
  if (typeof b.name !== 'string' || !b.name.trim()) out.push('name: bắt buộc');
  for (const k of ['tagline', 'cta', 'logo'] as const) if (b[k] !== undefined && typeof b[k] !== 'string') out.push(`${k}: phải là chữ`);
  if (b.captions !== undefined) {
    const c = isObj(b.captions) ? b.captions : {};
    for (const k of ['color', 'outline'] as const) if (c[k] !== undefined && !(typeof c[k] === 'string' && HEX.test(c[k] as string))) out.push(`captions.${k}: màu dạng #rrggbb`);
  }
  if (b.fonts !== undefined && !(Array.isArray(b.fonts) && b.fonts.every((f) => typeof f === 'string'))) out.push('fonts: danh sách tên vai trò font (popost font list)');
  if (project && typeof b.logo === 'string' && !b.logo.startsWith('TODO') && !existsSync(join(project, b.logo))) out.push(`logo: không có file project/${b.logo}`);
  return out;
};

/** The names of the slots a scene's HTML has. */
export const sceneSlots = (html: string): Set<string> => new Set([...html.matchAll(/data-slot\s*=\s*"([^"]+)"/g)].map((m) => m[1] as string));

const TEXT_SLOTS: Record<string, keyof Brand> = { brand: 'name', 'brand-name': 'name', tagline: 'tagline', cta: 'cta' };

/**
 * A fill with the brand written into every scene and overlay that has a place for it, and the caption colours.
 * Returns the new fill and what was set where. `readScene` gives a scene's HTML by its project-relative path.
 */
export const applyBrand = (fill: Json, brand: Brand, readScene: (path: string) => string | undefined): { fill: Json; set: string[] } => {
  const set: string[] = [];
  const shots = (Array.isArray(fill.shots) ? fill.shots : []).map((raw, i) => {
    if (!isObj(raw)) return raw;
    const shot: Json = { ...raw };
    const places: { key: 'shot' | 'overlay'; scene: string; slots: Json }[] = [];
    if (typeof shot.scene === 'string') places.push({ key: 'shot', scene: shot.scene, slots: isObj(shot.slots) ? { ...shot.slots } : {} });
    if (isObj(shot.overlay) && typeof shot.overlay.scene === 'string') places.push({ key: 'overlay', scene: shot.overlay.scene, slots: isObj(shot.overlay.slots) ? { ...shot.overlay.slots } : {} });
    for (const p of places) {
      const html = readScene(p.scene);
      if (!html) continue;
      const names = sceneSlots(html);
      for (const [slot, field] of Object.entries(TEXT_SLOTS)) {
        const value = brand[field];
        if (names.has(slot) && typeof value === 'string' && value) {
          p.slots[slot] = value;
          set.push(`cảnh ${i + 1}${p.key === 'overlay' ? ' (overlay)' : ''}: ${slot}`);
        }
      }
      if (names.has('logo') && brand.logo) {
        // an <img> slot takes a path relative to the scene file
        p.slots.logo = relative(dirname(p.scene), brand.logo) || brand.logo;
        set.push(`cảnh ${i + 1}${p.key === 'overlay' ? ' (overlay)' : ''}: logo`);
      }
      if (Object.keys(p.slots).length) {
        if (p.key === 'shot') shot.slots = p.slots;
        else shot.overlay = { ...(shot.overlay as Json), slots: p.slots };
      }
    }
    return shot;
  });
  const out: Json = { ...fill, shots };
  if (brand.captions?.color) {
    out.captionColor = brand.captions.color;
    set.push('captionColor');
  }
  if (brand.captions?.outline) {
    out.captionOutline = brand.captions.outline;
    set.push('captionOutline');
  }
  return { fill: out, set };
};

export interface BrandResult {
  readonly ok: boolean;
  readonly code: number;
  readonly error?: string;
  readonly left?: readonly string[];
  readonly set?: readonly string[];
  readonly fonts?: readonly string[];
  readonly next?: readonly string[];
}

export const brandInit = (dir: string): BrandResult => {
  const file = join(resolve(dir), 'brand.json');
  if (existsSync(file)) return { ok: true, code: 0, next: [`${file} đã có; sửa nó rồi chạy rk brand apply.`] };
  writeFileSync(file, JSON.stringify(BRAND_TEMPLATE, null, 2));
  return { ok: true, code: 0, next: [`Điền ${file} (bỏ các trường không dùng), rồi rk brand apply.`] };
};

export const brandApply = async (run: Runner, env: NodeJS.ProcessEnv, dir: string, brandFile?: string): Promise<BrandResult> => {
  const work = resolve(dir);
  const project = join(work, 'project');
  const file = resolve(work, brandFile ?? 'brand.json');
  if (!existsSync(file)) return { ok: false, code: 1, error: `không có ${file}`, next: ['rk brand init để tạo bản mẫu.'] };
  const brand = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  const problems = brandProblems(brand, project);
  if (problems.length) return { ok: false, code: 1, error: 'brand.json chưa dùng được', left: problems };
  const fillPath = join(work, 'fill.json');
  if (!existsSync(fillPath)) return { ok: false, code: 1, error: 'chưa có fill.json', next: ['rk plan rồi lưu fill.draft.json thành fill.json.'] };
  const fill = JSON.parse(readFileSync(fillPath, 'utf8')) as Json;
  const { fill: branded, set } = applyBrand(fill, brand as Brand, (p) => (existsSync(join(project, p)) ? readFileSync(join(project, p), 'utf8') : undefined));
  copyFileSync(fillPath, `${fillPath}.bak`);
  writeFileSync(fillPath, JSON.stringify(branded, null, 2));
  const fonts = (brand as Brand).fonts ?? [];
  if (fonts.length) {
    const f = await run(['video', 'scene', 'font', project, '--roles', fonts.join(',')], { env });
    if (f.code !== 0) return { ok: false, code: 1, error: `popost video scene font: ${f.stdout.trim() || f.stderr.trim()}`, set };
  }
  return {
    ok: true,
    code: 0,
    set,
    fonts,
    next: [
      set.some((s) => /brand|tagline|cta|logo/.test(s)) ? 'fill.json đã có thương hiệu (bản cũ: fill.json.bak).' : 'Không scene nào có data-slot="brand|tagline|cta|logo": thêm chỗ đó vào scene để brand.json điền được.',
      ...(fonts.length ? [`Đã cài font: ${fonts.join(', ')}; scene dùng chúng qua <link rel="stylesheet" href="../css/<vai trò>.css">.`] : []),
      'Dựng lại: rk make (clip đã có thì dựng thẳng, miễn phí).',
    ],
  };
};
