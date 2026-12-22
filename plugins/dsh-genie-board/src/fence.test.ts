import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply as applyBoard } from './board';
import { apply as applyManager, minimumGenieVersion } from './index';
import type { HostContext } from './runtime';
import { apply as applyWorkflows } from './workflows';

/**
 * Who may reach a Genie route, on both Host generations.
 *
 * Below DSH 0.3 the plugin asks `connection.requestRejection`. DSH 0.3 removed
 * it: its web server verifies the credential itself and passes the handler the
 * Peer it admitted. A real 0.3 Host refuses a bad cookie before any handler
 * runs, so these tests are the proof of the plugin's own check.
 */

const ROUTES = [
  ['GET', '/api/genie-board/health'],
  ['GET', '/api/genie-board/workspaces'],
  ['POST', '/api/genie-board/action'],
  ['GET', '/api/genie-board/workflows'],
  ['GET', '/api/genie-board/workflows/document'],
] as const;

type Route = Parameters<HostContext['webServer']['register']>[0];
type Connection = HostContext['connection'];

let bin = '';
const previousPath = process.env.PATH;
const servers: Server[] = [];

beforeAll(async () => {
  bin = await realpath(await mkdtemp(join(tmpdir(), 'genie-fence-test-')));
  await writeFile(join(bin, 'genie'), `#!/bin/sh\necho '${minimumGenieVersion}'\n`, { mode: 0o755 });
});
afterAll(async () => {
  for (const server of servers) server.close();
  await rm(bin, { recursive: true, force: true });
});

const owner = () => ({ principal: { kind: 'owner' }, signal: new AbortController().signal });

/** `authentication` is the credential registry only a 0.3 Host provides. */
async function host(connection: Connection, authentication: boolean) {
  const routes = new Map<string, Route>();
  const services = new Map<string, unknown>();
  if (authentication) services.set('connection.authentication', { authenticate: () => ({ rejection: 401 }) });
  const seen = { handled: 0 };
  const ctx: HostContext = {
    workspaceRegistry: {
      list() {
        seen.handled++;
        return [];
      },
    },
    connection,
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    effect(effect) {
      effect();
    },
    provide(name, value) {
      services.set(name, value);
      return () => services.delete(name);
    },
    get: (name) => services.get(name),
  };
  process.env.PATH = bin;
  try {
    await applyManager(ctx);
  } finally {
    process.env.PATH = previousPath;
  }
  applyBoard(ctx);
  applyWorkflows(ctx);

  let admitted: unknown;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const route = routes.get((req.url ?? '').split('?')[0] ?? '');
    if (route) void route.handler(req, res, admitted);
    else res.writeHead(404).end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    routes,
    seen,
    async status(method: string, path: string, peer: unknown, headers: Record<string, string> = {}) {
      admitted = peer;
      const response = await fetch(`${origin}${path}`, {
        method,
        headers: { origin, 'content-type': 'application/json', ...headers },
        ...(method === 'POST' ? { body: JSON.stringify({ action: 'list', workspaceId: 'x' }) } : {}),
      });
      await response.arrayBuffer();
      return response.status;
    },
  };
}

const statuses = async (h: Awaited<ReturnType<typeof host>>, peer: unknown, cookie = '') =>
  Promise.all(ROUTES.map(([method, path]) => h.status(method, path, peer, { cookie }))).then((all) => new Set(all));

const cookieCheck: Connection = {
  requestRejection: (req) => (req.headers.cookie === 'session=valid' ? undefined : 401),
};

test('every route states required authentication to the web server', async () => {
  const h = await host({}, true);
  expect([...h.routes.keys()].sort()).toEqual(ROUTES.map(([, path]) => path).sort());
  for (const route of h.routes.values()) expect(route.auth).toBe('required');
});

describe('a DSH 0.3 Host: the admitted Peer', () => {
  const unreadable = {
    get principal(): never {
      throw new Error('disposed');
    },
  };
  const aborted = new AbortController();
  aborted.abort();

  test.each([
    ['no peer', undefined],
    ['a null peer', null],
    ['a non-owner peer', { principal: { kind: 'guest' }, signal: new AbortController().signal }],
    ['a string', 'owner'],
    ['an empty object', {}],
    ['a null principal', { principal: null, signal: new AbortController().signal }],
    ['a peer without a signal', { principal: { kind: 'owner' } }],
    ['a disposed peer', { principal: { kind: 'owner' }, signal: aborted.signal }],
    ['a peer that throws on read', unreadable],
  ])('%s is 401 on every route and runs no handler', async (_label, peer) => {
    const h = await host({}, true);
    expect(await statuses(h, peer)).toEqual(new Set([401]));
    expect(h.seen.handled).toBe(0);
  });

  test('an owner peer reaches the handlers', async () => {
    const h = await host({}, true);
    expect(await h.status('GET', '/api/genie-board/health', owner())).toBe(200);
    expect(await h.status('GET', '/api/genie-board/workspaces', owner())).toBe(200);
    expect(h.seen.handled).toBe(1);
  });

  test.each([
    ['a foreign origin', { origin: 'https://evil.test' }, 403],
    ['a cross-site fetch', { 'sec-fetch-site': 'cross-site' }, 403],
    ['a non-JSON body', { 'content-type': 'text/plain' }, 415],
  ] as const)('a mutation from %s is refused even for an owner', async (_label, headers, code) => {
    const h = await host({}, true);
    expect(await h.status('POST', '/api/genie-board/action', owner(), headers)).toBe(code);
    expect(h.seen.handled).toBe(0);
  });
});

describe('a Host with requestRejection: it alone decides', () => {
  test.each([false, true])('an invalid cookie is 401 whatever the peer (0.3 registry: %p)', async (registry) => {
    const h = await host(cookieCheck, registry);
    expect(await statuses(h, owner(), 'session=invalid')).toEqual(new Set([401]));
    expect(h.seen.handled).toBe(0);
  });

  test('a valid cookie needs no peer', async () => {
    const h = await host(cookieCheck, false);
    expect(await h.status('GET', '/api/genie-board/workspaces', undefined, { cookie: 'session=valid' })).toBe(200);
  });

  test('its 403 is passed on', async () => {
    const h = await host({ requestRejection: () => 403 }, false);
    expect(await statuses(h, owner())).toEqual(new Set([403]));
  });

  test.each([null, false, 0, ''])('%p is not an acceptance', async (answer) => {
    const h = await host({ requestRejection: () => answer as never }, false);
    expect(await statuses(h, owner())).toEqual(new Set([401]));
  });

  test('a check that throws is 401', async () => {
    const h = await host(
      {
        requestRejection() {
          throw new Error('inactive context');
        },
      },
      true,
    );
    expect(await statuses(h, owner())).toEqual(new Set([401]));
    expect(h.seen.handled).toBe(0);
  });
});

test('a Host with neither mechanism is refused at assembly, with no route registered', async () => {
  await expect(host({}, false)).rejects.toThrow(
    'requires the host service "connection.requestRejection" or "connection.authentication"',
  );
});
