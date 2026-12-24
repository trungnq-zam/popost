import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../src/adapters';
import { fileSha256 } from '../src/animatic';
import { brandApply } from '../src/brand';
import { make } from '../src/make';
import { plan } from '../src/plan';
import { runPopost } from '../src/popost';
import { parseVariants, variantFill, variants } from '../src/variants';
import { hasMediaTools, hasPopost } from './helpers';

const fill = {
  shots: [{ footage: 'assets/clip-01.mp4', in: 0, overlay: { scene: 'scenes/overlay.html', slots: { brand: 'AI 101' } } }, { scene: 'scenes/end.html', slots: { offer1: 'Hỏi rõ ràng,' } }, { footage: 'assets/capture-03.mp4', in: 0 }],
  captions: ['AI 101 giới thiệu', 'giao vai trò rõ ràng'],
};

describe('variants.json', () => {
  it('refuses bad names, duplicates, caption keys that are no numbers, and TODOs', () => {
    expect(parseVariants([]).problems).toEqual(['variants.json: một danh sách các biến thể']);
    const { problems } = parseVariants([{ name: 'a b' }, { name: 'x' }, { name: 'x', captions: { first: 'y' } }, { name: 'z', captions: { '1': 'TODO' } }]);
    expect(problems).toEqual(['[0].name: chữ, số, - _ . (tối đa 40)', '[2].name: trùng "x"', '[2].captions: { "<số thứ tự>": "dòng mới" }', '[3].captions.1: TODO']);
  });

  it('changes the captions by number and merges slots into the scene or the overlay of a shot', () => {
    const { fill: f, problems } = variantFill(fill, { name: 'hook-b', captions: { '1': 'Bạn đang hỏi AI sai cách?' }, slots: { '1': { tagline: 'DÙNG AI CHO ĐÚNG' }, '2': { offer1: 'Hỏi đủ ý,' } } });
    expect(problems).toEqual([]);
    expect(f.captions).toEqual(['Bạn đang hỏi AI sai cách?', 'giao vai trò rõ ràng']);
    const shots = f.shots as Record<string, Record<string, unknown>>[];
    expect(shots[0]?.overlay).toEqual({ scene: 'scenes/overlay.html', slots: { brand: 'AI 101', tagline: 'DÙNG AI CHO ĐÚNG' } });
    expect(shots[1]?.slots).toEqual({ offer1: 'Hỏi đủ ý,' });
    // the original fill is left as it was
    expect(fill.captions[0]).toBe('AI 101 giới thiệu');
  });

  it('says which caption or shot does not exist, and a footage shot with no overlay to take slots', () => {
    const { problems } = variantFill(fill, { name: 'v', captions: { '9': 'x' }, slots: { '3': { a: 'b' }, '7': { a: 'b' } } });
    expect(problems).toEqual(['v: không có dòng chữ 9 (có 2)', 'v: cảnh 3 không có scene hay overlay để nhận slot', 'v: không có cảnh 7']);
  });

  it('only reuses real clips: a placeholder of rk animatic stops it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-variants-'));
    mkdirSync(join(dir, 'project/assets'), { recursive: true });
    mkdirSync(join(dir, 'project/.rk'), { recursive: true });
    writeFileSync(join(dir, 'project/video.json'), '{}');
    writeFileSync(join(dir, 'fill.json'), JSON.stringify(fill));
    writeFileSync(join(dir, 'project/assets/clip-01.mp4'), 'placeholder bytes');
    writeFileSync(join(dir, 'project/assets/capture-03.mp4'), 'a real capture');
    writeFileSync(join(dir, 'project/.rk/placeholders.json'), JSON.stringify([{ file: 'assets/clip-01.mp4', sha256: fileSha256(join(dir, 'project/assets/clip-01.mp4')) }]));
    writeFileSync(join(dir, 'variants.json'), JSON.stringify([{ name: 'a', captions: { '1': 'x' } }]));
    const r = await variants(async () => ({ code: 0, stdout: '', stderr: '' }), {}, { dir });
    expect(r).toMatchObject({ ok: false, left: ['assets/clip-01.mp4'] });
  });
});

const demo = join(packageRoot(), '../../skills/popost/references/video-examples/template-demo');
const fakeGen = `node ${join(packageRoot(), 'adapters/gen-fake/gen-fake.mjs')}`;

describe.skipIf(!hasPopost() || !existsSync(demo) || !hasMediaTools())('brand and variants on the popost demo template', () => {
  it('brands the scenes, then renders two hooks from the same clips', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-variants-e2e-'));
    cpSync(demo, join(dir, 'template'), { recursive: true });
    const env = { ...process.env, POPOST_GEN_CMD: fakeGen };
    await plan(runPopost, env, { dir, template: 'template' });
    const f = JSON.parse(readFileSync(join(dir, 'fill.draft.json'), 'utf8')) as { shots: { scene?: string }[]; captions: string[]; note?: string };
    f.captions = ['Xem kết quả trước', 'Chỉ cần ba bước', 'Bước một: chọn ý tưởng', 'Bước hai', 'Theo dõi để xem tiếp'];
    delete f.note;
    writeFileSync(join(dir, 'fill.json'), JSON.stringify(f));
    for (const s of f.shots) {
      if (s.scene) writeFileSync(join(dir, 'project', s.scene), '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:360px;height:640px;overflow:hidden;background:#264653;font-family:Helvetica,Arial,sans-serif}.b{position:absolute;left:20px;top:40px;width:320px;font-size:28px;font-weight:700;color:#e9c46a}</style></head><body><div class="b" data-slot="brand">brand</div></body></html>');
    }
    writeFileSync(join(dir, 'brand.json'), JSON.stringify({ name: 'AI 101', captions: { color: '#ffffff', outline: '#111111' } }));
    expect((await brandApply(runPopost, env, dir)).ok).toBe(true);
    await make(runPopost, env, { dir });
    const requests = JSON.parse(readFileSync(join(dir, 'requests.draft.json'), 'utf8')) as { prompt: string }[];
    (requests[0] as { prompt: string }).prompt = 'Bàn tay đặt một tách cà phê lên bàn gỗ';
    writeFileSync(join(dir, 'requests.json'), JSON.stringify(requests));
    await make(runPopost, env, { dir });
    expect((await make(runPopost, env, { dir, agreed: 'đồng ý (bộ sinh giả)', confirm: true, maxCredits: 0 })).stage).toBe('rendered');

    writeFileSync(join(dir, 'variants.json'), JSON.stringify([{ name: 'hook-a', captions: { '1': 'Bạn hỏi AI sai cách?' } }, { name: 'hook-b', captions: { '1': '3 giây để AI hiểu bạn' } }]));
    const r = await variants(runPopost, env, { dir });
    expect(r.error).toBeUndefined();
    expect(r.variants?.map((v) => [v.name, v.ok, v.error])).toEqual([['hook-a', true, undefined], ['hook-b', true, undefined]]);
    expect(existsSync(join(dir, 'variants/hook-a/hook-a.mp4'))).toBe(true);
    expect(r.sheet && existsSync(r.sheet)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'variants/hook-b/fill.json'), 'utf8')).captions[0]).toBe('3 giây để AI hiểu bạn');
  });
});
