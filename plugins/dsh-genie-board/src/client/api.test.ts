import { afterEach, describe, expect, test } from 'bun:test';
import { api } from './api';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(body: string, status: number): void {
  globalThis.fetch = (async () => new Response(body, { status })) as unknown as typeof fetch;
}

describe('board client answers', () => {
  test('a plain-text refusal names the status, not a JSON parse error', async () => {
    answer('Unauthorized', 401);
    await expect(api.health()).rejects.toThrow('Sign in to DSH again (401)');
    answer('Bad gateway', 502);
    await expect(api.health()).rejects.toThrow('Request failed (502)');
  });

  test('a JSON refusal keeps its own message, and a good answer is returned', async () => {
    answer('{"error":"unknown workspace"}', 404);
    await expect(api.health()).rejects.toThrow('unknown workspace');
    answer('[]', 200);
    expect(await api.workspaces()).toEqual([]);
  });
});
