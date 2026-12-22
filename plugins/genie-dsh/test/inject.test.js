// The plugin's declared inject, checked under real Cordis. Cordis throws on a service read
// that the plugin did not inject ("cannot get property ... without inject"), and the unit
// tests hand reap.js a plain object, so a missing inject only shows in a running DSH. The
// wish copy sweep reads ctx.agents.list(); without 'agents' in inject that read threw,
// every ended copy was kept as 'activity-unknown', and wishes stopped at LIVE_COPIES_MAX.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Context, Service } from '@deepseek-ai/cordis';
import { inject } from '../index.js';

async function rootWith(names) {
  const root = new Context();
  for (const name of names) {
    const Stub = class extends Service {
      constructor(ctx) {
        super(ctx, name);
      }
      list() {
        return [];
      }
    };
    Object.defineProperty(Stub, 'name', { value: `stub-${name}` });
    await root.plugin(Stub);
  }
  return root;
}

test('the plugin injects the agents registry the wish copy sweep reads', async () => {
  const root = await rootWith(new Set([...inject, 'agents']));
  let read;
  await root.plugin({
    name: 'genie-inject-probe',
    inject,
    apply(ctx) {
      try {
        read = ctx.agents.list();
      } catch (error) {
        read = error;
      }
    },
  });
  assert.ok(Array.isArray(read), `ctx.agents.list() under the plugin's inject: ${read?.message ?? read}`);
});

test('under real Cordis the plugin can ask what still runs for a session, and hears a provider', async () => {
  const root = await rootWith(new Set(inject));
  const ask = (ctx) => ctx.waterfall('workspace/session-activity', { sessionId: 's' }, async () => []);
  let scope;
  await root.plugin({
    name: 'genie-activity-probe',
    inject,
    apply(ctx) {
      scope = ctx;
    },
  });
  assert.deepEqual(await ask(scope), []);
  root.on('workspace/session-activity', async ({ sessionId }, next) => [
    { kind: 'job', items: [{ id: sessionId }] },
    ...(await next()),
  ]);
  assert.deepEqual(await ask(scope), [{ kind: 'job', items: [{ id: 's' }] }]);
});
