/**
 * The Rust front door's messages tell people what to type. `genie-rs` is not on PATH, so a command
 * they name has to be a registered `genie` one, never a bare `genie-rs` verb.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import { Command } from 'commander';
import { registerV5TaskCommands } from './v5-task.js';

const CRATES = join(import.meta.dir, '..', '..', 'crates');
/** A `genie-rs` verb offered as something to type: after "run", or behind the binary's name. */
const RS_COMMAND =
  /(?:(?<![\w-])[Rr]un ['`]?|\bgenie-rs )(?:forge-sync|export|status|list|usage|start|push|link|unlink)\b/;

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
    const help = Bun.spawnSync([process.execPath, join(import.meta.dir, '..', 'genie.ts'), '--help']).stdout.toString();
    const commands = [...help.matchAll(/^ {2}([a-z][\w-]*)/gm)].map((m) => m[1]);
    expect(commands).toContain('doctor');
    const wrong = literals().filter(
      ({ text }) =>
        RS_COMMAND.test(text) || [...text.matchAll(/['`]genie ([\w-]+)/g)].some((m) => !commands.includes(m[1])),
    );
    expect(wrong).toEqual([]);
  });
});
