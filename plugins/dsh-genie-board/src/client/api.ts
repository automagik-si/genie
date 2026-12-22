import type { WorkflowEntry } from '../catalog';
import type { Aggregate } from '../schema';

export type { Aggregate, WorkflowEntry };
export type Card = Aggregate['lanes'][number]['cards'][number];
export interface Workspace {
  id: string;
  title: string;
}
export interface Board {
  id: string;
  name: string;
  laneCount: number;
  cardCount: number;
}
export interface Health {
  compatible: boolean;
  version: string;
  minimumGenieVersion: string;
  error: string;
  /** Which sub-rows the manager row has mounted; absent on a pre-split Host. */
  mounted?: { board?: boolean; workflows?: boolean };
  /** The resolved per-row config, manager first. */
  config?: Record<string, Record<string, unknown>>;
}

/** DSH 0.3 refuses a request in plain text before the plugin sees it, so only a good answer must be JSON. */
async function readAnswer<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  const refusal = (await response.json().catch(() => null)) as { error?: string } | null;
  const fallback = response.status === 401 ? 'Sign in to DSH again' : 'Request failed';
  throw new Error(refusal?.error ?? `${fallback} (${response.status})`);
}

async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const query = new URLSearchParams(params).toString();
  const response = await fetch(`/api/genie-board/${path}${query ? `?${query}` : ''}`, {
    headers: { accept: 'application/json' },
  });
  return readAnswer<T>(response);
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/genie-board/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  return readAnswer<T>(response);
}

export const api = {
  health: () => get<Health>('health'),
  workspaces: () => get<Workspace[]>('workspaces'),
  boards: (workspaceId: string) => post<Board[]>('action', { action: 'list', workspaceId }),
  load: (workspaceId: string, boardRef: string) => post<Aggregate>('action', { action: 'load', workspaceId, boardRef }),
  mutate: (workspaceId: string, boardRef: string, action: string, extra: Record<string, unknown>) =>
    post<Aggregate>('action', { action, workspaceId, boardRef, ...extra }),
  workflows: (workspaceId: string) => get<WorkflowEntry[]>('workflows', { workspaceId }),
  // The workflows row owns its own document path rather than a shared
  // `/document?kind=`: two cordis rows cannot share one exact route, and the
  // split is what made disabling a row remove exactly that row's surface.
  document: (workspaceId: string, name: string) => get<{ text: string }>('workflows/document', { workspaceId, name }),
};

/** Remembered per browser: the last workspace and board the person looked at. */
export const remembered = {
  get(key: string): string | undefined {
    try {
      return window.localStorage.getItem(`genie-board:${key}`) ?? undefined;
    } catch {
      return undefined;
    }
  },
  set(key: string, value: string): void {
    try {
      window.localStorage.setItem(`genie-board:${key}`, value);
    } catch {
      // Storage may be unavailable; the panel works without it.
    }
  },
};
