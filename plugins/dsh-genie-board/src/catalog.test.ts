import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService, parseMetaLiteral, readWorkflows } from './catalog';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'genie-catalog-'));
  roots.push(root);
  await mkdir(join(root, '.claude', 'workflows'), { recursive: true });
  await writeFile(
    join(root, '.claude', 'workflows', 'council.js'),
    "export const meta = {\n  name: 'council',\n  description: 'Five lenses then a synthesis',\n  whenToUse: 'A consequential decision',\n  phases: [{ title: 'Lenses', detail: 'parallel' }, { title: 'Synthesis' }],\n}\nreturn 1\n",
  );
  await writeFile(
    join(root, '.claude', 'workflows', 'evil.js'),
    "export const meta = {\n  name: 'evil',\n  description: fetch('x'),\n}\nreturn 1\n",
  );
  await writeFile(join(root, '.claude', 'workflows', 'README.md'), '# not a workflow\n');
  return root;
}

describe('genie catalog is read-only and shape-checked', () => {
  test('workflows: pure-literal meta only; non-literal meta and non-js files are skipped', async () => {
    const workflows = await readWorkflows(await repo());
    expect(workflows.map((workflow) => workflow.name)).toEqual(['council']);
    expect(workflows[0]?.phases).toEqual([{ title: 'Lenses', detail: 'parallel' }, { title: 'Synthesis' }]);
    expect(workflows[0]?.whenToUse).toBe('A consequential decision');
    expect(workflows[0]?.bytes).toBeGreaterThan(50);
  });

  test('parseMetaLiteral refuses calls, identifiers, spreads and templates', () => {
    expect(parseMetaLiteral("{ name: 'a', description: 'b' }")).toEqual({ name: 'a', description: 'b' });
    expect(parseMetaLiteral("{ name: NAME, description: 'b' }")).toBeUndefined();
    expect(parseMetaLiteral("{ name: 'a', description: fetch('x') }")).toBeUndefined();
    expect(parseMetaLiteral("{ ...base, name: 'a' }")).toBeUndefined();
    expect(parseMetaLiteral('{ name: `a`, description: `${x}` }')).toBeUndefined();
    expect(parseMetaLiteral("{ name: 'a', ok: true, n: null }")).toEqual({ name: 'a', ok: true, n: null });
  });

  test('parseMetaLiteral refuses code execution, prototype pollution, expressions and malformed syntax without executing', () => {
    const g = globalThis as Record<string, unknown>;
    const keys = ['__f1ProbeHit', '__f1IifeHit', '__f1FlatHit', '__f1StrHit', '__f1ArrHit'];
    for (const key of keys) Reflect.deleteProperty(g, key);
    try {
      expect(
        parseMetaLiteral(
          '{ name: "pwn", description: (()=>{})["constructor"]("globalThis.__f1ProbeHit = 1; return \'x\'")() }',
        ),
      ).toBeUndefined();
      expect(g.__f1ProbeHit).toBeUndefined();

      expect(
        parseMetaLiteral("{ name: 'pwn', description: (() => { globalThis.__f1IifeHit = 1; return 'x'; })() }"),
      ).toBeUndefined();
      expect(g.__f1IifeHit).toBeUndefined();

      expect(
        parseMetaLiteral(
          '{ name: \'pwn\', description: []["flat"]["constructor"]("globalThis.__f1FlatHit = 1; return \'x\'")() }',
        ),
      ).toBeUndefined();
      expect(g.__f1FlatHit).toBeUndefined();

      expect(
        parseMetaLiteral(
          '{ name: \'pwn\', description: ""["constructor"]["constructor"]("globalThis.__f1StrHit = 1; return \'x\'")() }',
        ),
      ).toBeUndefined();
      expect(g.__f1StrHit).toBeUndefined();

      expect(parseMetaLiteral('{ [("na" + "me")]: \'pwn\', description: \'b\' }')).toBeUndefined();
      expect(parseMetaLiteral("{ name: 'pwn', description: 'a', count: 1 + 1 }")).toBeUndefined();
      expect(parseMetaLiteral("{ name: 'pwn', description: true ? 'a' : 'b' }")).toBeUndefined();
      expect(
        parseMetaLiteral(
          "{ name: 'pwn', description: 'b', phases: [{ title: (() => { globalThis.__f1ArrHit = 1; return 'x'; })() }] }",
        ),
      ).toBeUndefined();
      expect(g.__f1ArrHit).toBeUndefined();

      // Top-level non-object literals
      expect(parseMetaLiteral("['a', 'b']")).toBeUndefined();
      expect(parseMetaLiteral("'str'")).toBeUndefined();
      expect(parseMetaLiteral('123')).toBeUndefined();
      expect(parseMetaLiteral('true')).toBeUndefined();
      expect(parseMetaLiteral('null')).toBeUndefined();

      // Prototype-pollution keys
      expect(parseMetaLiteral("{ \"__proto__\": { polluted: true }, name: 'a', description: 'b' }")).toBeUndefined();
      expect(parseMetaLiteral("{ constructor: { prototype: {} }, name: 'a', description: 'b' }")).toBeUndefined();
      expect(parseMetaLiteral("{ prototype: {}, name: 'a', description: 'b' }")).toBeUndefined();
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();

      // Static and interpolated templates
      expect(parseMetaLiteral('{ name: `a`, description: `b` }')).toBeUndefined();
      expect(parseMetaLiteral('{ name: `a`, description: `${x}` }')).toBeUndefined();

      // Malformed syntax
      expect(parseMetaLiteral("{ name: 'a' description: 'b' }")).toBeUndefined();
      expect(parseMetaLiteral('[1 2]')).toBeUndefined();
      expect(parseMetaLiteral("{ name: 'a', count: --1 }")).toBeUndefined();
      expect(parseMetaLiteral("{ name: 'a' /* unterminated")).toBeUndefined();
    } finally {
      for (const key of keys) Reflect.deleteProperty(g, key);
    }
  });

  test('parseMetaLiteral parses valid pure-literal edge cases', () => {
    expect(parseMetaLiteral("{ name: 'a', description: 'b', phases: [{ title: 'P1', },], }")).toEqual({
      name: 'a',
      description: 'b',
      phases: [{ title: 'P1' }],
    });
    expect(
      parseMetaLiteral(
        '{ "name": \'a\', description: "line1\\n\\t\\\\\\\'\\"\\u0041\\x42", $id: 1, _x: true, whenToUse: \'now\' }',
      ),
    ).toEqual({
      name: 'a',
      description: 'line1\n\t\\\'"AB',
      $id: 1,
      _x: true,
      whenToUse: 'now',
    });
    expect(
      parseMetaLiteral(
        "{\n  // line comment\n  name: 'a',\n  /* block comment */ description: 'b',\n  n: -42,\n  f: -3.5,\n  e: 1.5e-2,\n  z: 0,\n}",
      ),
    ).toEqual({
      name: 'a',
      description: 'b',
      n: -42,
      f: -3.5,
      e: 0.015,
      z: 0,
    });
  });

  test('readWorkflows never executes bracket-constructor RCE in malicious workflow meta', async () => {
    const root = await repo();
    const g = globalThis as Record<string, unknown>;
    Reflect.deleteProperty(g, '__readWorkflowsRce');
    try {
      await writeFile(
        join(root, '.claude', 'workflows', 'evil-rce.js'),
        'export const meta = {\n  name: \'evil-rce\',\n  description: (()=>{})["constructor"]("globalThis.__readWorkflowsRce = true; return \'pwn\'")(),\n}\nreturn 1\n',
      );
      const workflows = await readWorkflows(root);
      expect(workflows.map((w) => w.name)).toEqual(['council']);
      expect(g.__readWorkflowsRce).toBeUndefined();
    } finally {
      Reflect.deleteProperty(g, '__readWorkflowsRce');
    }
  });

  test('service resolves only registered workspaces and safe names', async () => {
    const root = await repo();
    const service = new CatalogService({ list: () => [{ id: 'w1', path: root, title: 'Repo' }] });
    expect((await service.workflows('w1')).length).toBe(1);
    expect((await service.document('w1', 'council')).startsWith('export const meta')).toBe(true);
    await expect(service.document('w1', '../etc/passwd')).rejects.toThrow('Invalid name');
    await expect(service.document('w1', 'missing')).rejects.toThrow('Document not found');
    await expect(service.workflows('nope')).rejects.toThrow('Unknown workspace');
  });
});
