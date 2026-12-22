/**
 * The Rust front door's messages tell people what to type. `genie-rs` is not on PATH, so a command
 * they name has to be a `genie` one that is registered, or a tool they installed themselves.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import { Command } from 'commander';
import { registerV5TaskCommands } from './v5-task.js';

const CRATES = join(import.meta.dir, '..', '..', 'crates');
/** Programs a message may name besides genie. */
const INSTALLED = ['git', 'gh', 'glab'];

/** Every string literal of the shipped Rust sources: comments, char literals and test modules dropped. */
function literals(): { file: string; text: string }[] {
  const found: { file: string; text: string }[] = [];
  for (const file of new Glob('*/src/**/*.rs').scanSync(CRATES)) {
    const source = readFileSync(join(CRATES, file), 'utf8').split(/^#\[cfg\(test\)\]\s*\nmod /m)[0];
    for (const [token] of source.matchAll(/\/\/[^\n]*|'(?:\\.|[^'\\\n])'|"(?:\\[\s\S]|[^"\\])*"/g)) {
      if (token.startsWith('"')) found.push({ file, text: token.slice(1, -1).replace(/\\\n\s*/g, '') });
    }
  }
  return found;
}

function registeredTaskVerbs(): string[] {
  const program = new Command();
  registerV5TaskCommands(program);
  const task = program.commands.find((c) => c.name() === 'task');
  return task?.commands.map((c) => c.name()) ?? [];
}

/** The verbs of each `genie task a` or `genie task a | b | c` in `text`. */
const taskVerbs = (text: string) =>
  [...text.matchAll(/genie task ([a-z][\w-]*(?: \| [a-z][\w-]*)*)/g)].flatMap((m) => m[1].split(' | '));

describe('commands named by Rust messages', () => {
  test('every `genie task` verb they name is registered', () => {
    const registered = registeredTaskVerbs();
    const named = literals().flatMap(({ text }) => taskVerbs(text));
    expect(named).toContain('start');
    expect(named).toContain('export-rebuild');
    expect(named.filter((verb) => !registered.includes(verb))).toEqual([]);
  });

  test('a command they tell the reader to run is one the reader has', () => {
    const wrong = literals().filter(({ text }) => {
      // Quoted commands, then whatever follows "run" (an article is prose, not a command).
      const quoted = [...text.matchAll(/(?<!\w)'([a-z][\w-]*) [^']*'/g)].map((m) => m[1]);
      const run = [...text.matchAll(/(?<![\w-])run '?([a-z][\w-]*)/g)]
        .map((m) => m[1])
        .filter((word) => word !== 'the');
      const bad = [...quoted, ...run].some((program) => program !== 'genie' && !INSTALLED.includes(program));
      const otherGenie = [...text.matchAll(/'genie ([^']*)'/g)].some((m) => !m[1].startsWith('task '));
      // `genie-rs <verb>` is its own usage block's business only.
      return bad || otherGenie || (!text.startsWith('usage: genie-rs ') && /\bgenie-rs [a-z]/.test(text));
    });
    expect(wrong).toEqual([]);
  });
});
