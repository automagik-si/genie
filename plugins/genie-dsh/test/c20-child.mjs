// A second process on one team home, for the C20 sub-cases of isolation.test.js. Run with
// `node --import ./test/harness-resolve.mjs test/c20-child.mjs <mode> ...`.
//
//   host <root> <project> <role> [lockWaitMs]  a Genie host on <root>'s team home; reads one
//       JSON command per stdin line and answers one JSON line per command:
//       {op:'grant', title} -> {slug, sessionId}; {op:'ends', session, turns:[n...]} emits a
//       turn end per turn (seq = turn), waits until they settled -> {done:true}; {op:'exit'}.
//   hold <lockfile> <ms> <history>  writes a lock that names this live process, says `held`,
//       holds it <ms> (Atomics.wait), then writes <history> with `holder` = its token and
//       removes its lock.
//   lockinfo  prints the lock this process would write, then exits (its pid is then dead).
//
// The lock it writes is the format genie.js writes (C20): one JSON object naming the host
// (boot id, host name and PID namespace, /proc/self/ns/pid), the pid, the process start time
// (/proc/<pid>/stat field 22) and a token.
import { randomUUID } from 'node:crypto';
import { readFileSync, readlinkSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { createInterface } from 'node:readline';

const [mode, ...args] = process.argv.slice(2);

function lockOf(token = randomUUID()) {
  const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  const pidns = readlinkSync('/proc/self/ns/pid');
  return { v: 1, host: { boot, name: os.hostname(), pidns }, pid: process.pid, start, token };
}

if (mode === 'lockinfo') {
  process.stdout.write(`${JSON.stringify(lockOf())}\n`);
} else if (mode === 'hold') {
  const [lock, ms, history] = args;
  const mine = lockOf();
  writeFileSync(lock, JSON.stringify(mine), { flag: 'wx' });
  process.stdout.write('held\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms));
  const data = JSON.parse(readFileSync(history, 'utf8'));
  data.holder = mine.token;
  writeFileSync(`${history}.holder`, JSON.stringify(data, null, 2));
  renameSync(`${history}.holder`, history);
  unlinkSync(lock);
} else if (mode === 'host') {
  const [root, project, role, wait] = args;
  // As scratch() does in the test process: the system temp is not the fixture root.
  os.tmpdir = () => '/tmp';
  const { GENIE_KIND } = await import('../src/host/genie.js');
  const { compose, fakeTeam, grant } = await import('./team.js');
  const team = fakeTeam(root, { bots: { g: { id: 'g', name: 'Genie', kind: GENIE_KIND, workDir: project } } });
  const start = team.startTask;
  team.startTask = async (task) => `${role}-${await start(task)}`;
  const h = compose(team, { config: wait === undefined ? {} : { lockWaitMs: Number(wait) } });
  h.rt.genieWishes();
  const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
  for await (const line of createInterface({ input: process.stdin })) {
    const command = JSON.parse(line);
    if (command.op === 'exit') break;
    if (command.op === 'grant') {
      const answer = await grant(h.tools, 'g', { title: command.title, wish: 'Implement the wish.' });
      const slug = /on branch wish\/(\S+?)\./.exec(answer)?.[1];
      const entry = h.rt.genieWishes().find((wish) => wish.slug === slug);
      say({ answer, slug, sessionId: entry?.sessionId });
    } else if (command.op === 'ends') {
      for (const turn of command.turns)
        h.emit(command.session, {
          type: 'turn/end',
          seq: turn,
          time: Date.now(),
          data: { turn, reason: { kind: 'completed' } },
        });
      await h.rt.genieSweep();
      await h.rt.genieSweep();
      say({ done: true });
    }
  }
  h.dispose();
  await h.rt.genieReconciled;
}
