/**
 * `rk todo <target>`: what is still a placeholder. A JSON file: every string starting with TODO. A ref directory: its
 * elements.json. A work directory: ref/elements.json, fill.json, and the starter scenes rk plan wrote that were not
 * designed yet (they carry an `rk-todo` mark). Exit 1 while anything is left.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { todosLeft } from './draft';

export interface TodoReport {
  readonly ok: boolean;
  readonly checked: readonly string[];
  readonly left: readonly string[];
}

const jsonTodos = (file: string, label: string): string[] =>
  todosLeft(JSON.parse(readFileSync(file, 'utf8')) as unknown).map((t) => `${label} ${t}`);

export const todoReport = (target: string): TodoReport => {
  const t = resolve(target);
  if (t.endsWith('.json')) return { ok: jsonTodos(t, '').length === 0, checked: [t], left: jsonTodos(t, '').map((s) => s.trim()) };
  if (!existsSync(t) || !statSync(t).isDirectory()) throw new Error(`không có ${t}`);
  const checked: string[] = [];
  const left: string[] = [];
  // a ref directory (describe wrote it) or a work directory holding one
  const isRef = existsSync(join(t, 'measure.json'));
  const elements = isRef ? join(t, 'elements.json') : join(t, 'ref', 'elements.json');
  if (existsSync(elements)) {
    checked.push(elements);
    left.push(...jsonTodos(elements, isRef ? 'elements.json' : 'ref/elements.json'));
  } else if (isRef) {
    left.push('elements.json chưa có');
  }
  if (!isRef) {
    const fill = join(t, 'fill.json');
    const draft = join(t, 'fill.draft.json');
    if (existsSync(fill)) {
      checked.push(fill);
      left.push(...jsonTodos(fill, 'fill.json'));
    } else if (existsSync(draft)) {
      checked.push(draft);
      const n = jsonTodos(draft, '').length;
      left.push(`fill.json chưa có: fill.draft.json${n ? ` còn ${n} TODO` : ''}; điền xong thì lưu thành fill.json`);
    }
    const scenes = join(t, 'project', 'scenes');
    if (existsSync(scenes)) {
      for (const f of readdirSync(scenes).filter((n) => n.endsWith('.html')).sort()) {
        const p = join(scenes, f);
        checked.push(p);
        if (readFileSync(p, 'utf8').includes('rk-todo')) left.push(`project/scenes/${f}: scene khởi đầu của rk plan, chưa thiết kế`);
      }
    }
  }
  return { ok: left.length === 0, checked, left };
};
