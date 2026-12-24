import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { todoReport } from '../src/todo';

describe('rk todo', () => {
  const work = () => {
    const dir = mkdtempSync(join(tmpdir(), 'rk-todo-'));
    mkdirSync(join(dir, 'ref'));
    mkdirSync(join(dir, 'project/scenes'), { recursive: true });
    writeFileSync(join(dir, 'ref/elements.json'), JSON.stringify({ shots: [{ job: 'hook' }] }));
    return dir;
  };

  it('reports a missing fill.json while only the draft exists, and starter scenes not designed', () => {
    const dir = work();
    writeFileSync(join(dir, 'fill.draft.json'), JSON.stringify({ captions: ['TODO 1', 'TODO 2'] }));
    writeFileSync(join(dir, 'project/scenes/shot-08.html'), '<!-- rk-todo: design shot 8 -->');
    writeFileSync(join(dir, 'project/scenes/shot-02.html'), '<html>designed</html>');
    const r = todoReport(dir);
    expect(r.ok).toBe(false);
    expect(r.left).toEqual([
      'fill.json chưa có: fill.draft.json còn 2 TODO; điền xong thì lưu thành fill.json',
      'project/scenes/shot-08.html: scene khởi đầu của rk plan, chưa thiết kế',
    ]);
  });

  it('is clean once the fill and the scenes are done', () => {
    const dir = work();
    writeFileSync(join(dir, 'fill.json'), JSON.stringify({ captions: ['giao vai trò rõ ràng'] }));
    writeFileSync(join(dir, 'project/scenes/shot-08.html'), '<html>designed</html>');
    expect(todoReport(dir)).toMatchObject({ ok: true, left: [] });
  });

  it('checks the elements of a ref directory, and a single JSON file', () => {
    const dir = work();
    writeFileSync(join(dir, 'ref/measure.json'), '{}');
    writeFileSync(join(dir, 'ref/elements.json'), JSON.stringify({ shots: [{ layout: 'TODO: kind of picture' }] }));
    expect(todoReport(join(dir, 'ref')).left).toEqual(['elements.json shots[0].layout: TODO: kind of picture']);
    expect(todoReport(join(dir, 'ref/elements.json')).left).toEqual(['shots[0].layout: TODO: kind of picture']);
  });
});
