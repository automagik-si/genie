import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { clientError } from './runtime';
import type { Registry } from './service';

/**
 * Read-only catalog of a workspace's saved Genie workflows: documents in git
 * at `.claude/workflows/<name>.js`, each a pure-literal `export const meta`
 * block. Nothing is executed and nothing is written. Every path is derived
 * from the DSH workspace registry, never from the browser.
 *
 * This module used to carry a second catalog beside it — the retired skills
 * row's read of `skills/<name>/SKILL.md`. `@namastexlabs/dsh-skills` owns every
 * skills surface now, so this plugin reads workflows only.
 */

export interface WorkflowEntry {
  name: string;
  description: string;
  whenToUse?: string;
  phases: { title: string; detail?: string }[];
  /** Repository-relative path to the script. */
  path: string;
  /** Script size in bytes, so the panel can hint at cost without reading the body. */
  bytes: number;
}

const MAX_FILE = 256 * 1024;
const SAFE_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const META = /^export const meta = (\{[\s\S]*?\n\})\n/;

const FORBIDDEN_META_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Parse a pure-literal meta block without executing arbitrary code: strings, numbers, booleans, arrays and objects only. */
export function parseMetaLiteral(literal: string): Record<string, unknown> | undefined {
  let i = 0;

  const skipSpaceAndComments = (): void => {
    while (i < literal.length) {
      const ch = literal[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
        i++;
        continue;
      }
      if (ch === '/' && literal[i + 1] === '/') {
        i += 2;
        while (i < literal.length && literal[i] !== '\n' && literal[i] !== '\r') i++;
        continue;
      }
      if (ch === '/' && literal[i + 1] === '*') {
        i += 2;
        const close = literal.indexOf('*/', i);
        if (close === -1) throw new Error('unterminated block comment');
        i = close + 2;
        continue;
      }
      break;
    }
  };

  const readHex = (digits: number): number => {
    const slice = literal.slice(i, i + digits);
    if (slice.length !== digits || !/^[0-9a-fA-F]+$/.test(slice)) {
      throw new Error('invalid hex escape');
    }
    i += digits;
    return Number.parseInt(slice, 16);
  };

  const readString = (): string => {
    const quote = literal[i++];
    let out = '';
    while (i < literal.length) {
      const ch = literal[i++];
      if (ch === quote) return out;
      if (ch === '\n' || ch === '\r') throw new Error('unterminated string literal');
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      if (i >= literal.length) throw new Error('unterminated escape');
      const esc = literal[i++];
      switch (esc) {
        case '\\':
          out += '\\';
          break;
        case "'":
          out += "'";
          break;
        case '"':
          out += '"';
          break;
        case 'n':
          out += '\n';
          break;
        case 'r':
          out += '\r';
          break;
        case 't':
          out += '\t';
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case 'v':
          out += '\v';
          break;
        case '0':
          if (i < literal.length && /[0-9]/.test(literal[i] ?? '')) {
            throw new Error('octal escape not permitted');
          }
          out += '\0';
          break;
        case 'x':
          out += String.fromCharCode(readHex(2));
          break;
        case 'u':
          if (literal[i] === '{') {
            i++;
            const end = literal.indexOf('}', i);
            if (end === -1 || end === i) throw new Error('invalid unicode code point escape');
            const hex = literal.slice(i, end);
            if (!/^[0-9a-fA-F]+$/.test(hex)) throw new Error('invalid unicode code point escape');
            const cp = Number.parseInt(hex, 16);
            if (cp > 0x10ffff) throw new Error('unicode code point out of range');
            i = end + 1;
            out += String.fromCodePoint(cp);
          } else {
            out += String.fromCharCode(readHex(4));
          }
          break;
        case '\r':
          if (literal[i] === '\n') i++;
          break;
        case '\n':
          break;
        default:
          out += esc;
          break;
      }
    }
    throw new Error('unterminated string');
  };

  const readIdentKey = (): string => {
    const match = /^[A-Za-z_$][\w$]*/.exec(literal.slice(i));
    if (!match) throw new Error('invalid property key');
    i += match[0].length;
    return match[0];
  };

  const readNumber = (): number => {
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(literal.slice(i));
    if (!match) throw new Error('invalid number');
    const next = literal[i + match[0].length];
    if (next !== undefined && /[A-Za-z_$.]/.test(next)) {
      throw new Error('invalid number suffix');
    }
    i += match[0].length;
    const n = Number(match[0]);
    if (!Number.isFinite(n)) throw new Error('non-finite number');
    return n;
  };

  const readKeyword = (word: 'true' | 'false' | 'null', val: boolean | null): boolean | null => {
    if (!literal.startsWith(word, i)) throw new Error('unexpected token');
    const after = literal[i + word.length];
    if (after !== undefined && /[A-Za-z0-9_$]/.test(after)) {
      throw new Error('unexpected identifier');
    }
    i += word.length;
    return val;
  };

  const readArray = (): unknown[] => {
    i++; // '['
    const out: unknown[] = [];
    skipSpaceAndComments();
    if (literal[i] === ']') {
      i++;
      return out;
    }
    while (true) {
      out.push(readValue());
      skipSpaceAndComments();
      if (literal[i] === ']') {
        i++;
        return out;
      }
      if (literal[i] !== ',') throw new Error('expected comma or closing bracket');
      i++;
      skipSpaceAndComments();
      if (literal[i] === ']') {
        i++;
        return out;
      }
    }
  };

  const readObject = (): Record<string, unknown> => {
    i++; // '{'
    const out: Record<string, unknown> = {};
    skipSpaceAndComments();
    if (literal[i] === '}') {
      i++;
      return out;
    }
    while (true) {
      const ch = literal[i];
      const key = ch === "'" || ch === '"' ? readString() : readIdentKey();
      if (FORBIDDEN_META_KEYS.has(key)) throw new Error(`forbidden key: ${key}`);
      skipSpaceAndComments();
      if (literal[i] !== ':') throw new Error('expected colon');
      i++;
      const val = readValue();
      Object.defineProperty(out, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipSpaceAndComments();
      if (literal[i] === '}') {
        i++;
        return out;
      }
      if (literal[i] !== ',') throw new Error('expected comma or closing brace');
      i++;
      skipSpaceAndComments();
      if (literal[i] === '}') {
        i++;
        return out;
      }
    }
  };

  const readValue = (): unknown => {
    skipSpaceAndComments();
    const ch = literal[i];
    if (ch === '{') return readObject();
    if (ch === '[') return readArray();
    if (ch === "'" || ch === '"') return readString();
    if (ch === 't') return readKeyword('true', true);
    if (ch === 'f') return readKeyword('false', false);
    if (ch === 'n') return readKeyword('null', null);
    if (ch === '-' || (ch !== undefined && ch >= '0' && ch <= '9')) return readNumber();
    throw new Error('unsupported literal value');
  };

  try {
    const parsed = readValue();
    skipSpaceAndComments();
    if (i !== literal.length) return undefined;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function bounded(path: string): Promise<string | undefined> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_FILE) return undefined;
  return readFile(path, 'utf8');
}

export async function readWorkflows(root: string): Promise<WorkflowEntry[]> {
  const dir = join(root, '.claude', 'workflows');
  const files = await readdir(dir).catch(() => []);
  const entries: WorkflowEntry[] = [];
  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    const stem = file.slice(0, -3);
    if (!SAFE_NAME.test(stem)) continue;
    const text = await bounded(join(dir, file));
    if (!text) continue;
    const literal = META.exec(text)?.[1];
    const meta = literal ? parseMetaLiteral(literal) : undefined;
    if (!meta || meta.name !== stem || typeof meta.description !== 'string') continue;
    const phases = Array.isArray(meta.phases)
      ? meta.phases
          .filter(
            (phase): phase is { title: string; detail?: string } =>
              typeof phase === 'object' && phase !== null && typeof (phase as { title?: unknown }).title === 'string',
          )
          .map((phase) => ({
            title: phase.title,
            ...(typeof phase.detail === 'string' ? { detail: phase.detail } : {}),
          }))
      : [];
    entries.push({
      name: stem,
      description: meta.description,
      ...(typeof meta.whenToUse === 'string' ? { whenToUse: meta.whenToUse } : {}),
      phases,
      path: `.claude/workflows/${file}`,
      bytes: Buffer.byteLength(text),
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/** The requested document name, unvetted here: `CatalogService.document` is the one gate. */
export function documentName(url: string | undefined): string {
  return new URL(url ?? '/', 'http://localhost').searchParams.get('name') ?? '';
}

export class CatalogService {
  constructor(private readonly registry: Registry) {}
  private async root(workspaceId: string): Promise<string> {
    const workspace = this.registry.list().find((entry) => entry.id === workspaceId);
    if (!workspace) throw clientError('Unknown workspace');
    const path = await realpath(workspace.path);
    if (!(await stat(path)).isDirectory()) throw new Error('Workspace is not a directory');
    return path;
  }
  async workflows(workspaceId: string): Promise<WorkflowEntry[]> {
    return readWorkflows(await this.root(workspaceId));
  }
  /** The document body for one entry, read-only, path derived from the catalog listing only. */
  async document(workspaceId: string, name: string): Promise<string> {
    if (!SAFE_NAME.test(name)) throw clientError('Invalid name');
    const text = await bounded(join(await this.root(workspaceId), '.claude', 'workflows', `${name}.js`));
    if (text === undefined) throw clientError('Document not found');
    return text;
  }
}
