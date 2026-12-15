// How new conversations connect, from Settings → Agent CLI: dev-api's view of the choice and the saved AWS values,
// and the one write that checks them with AWS before keeping anything (claude-connection.mjs has the words).
import { devApi } from './reviews';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface ClaudeConnectionView {
  via: 'login' | 'aws';
  workspace: string;
  region: string;
  keySaved: boolean;
  state: string;
  checkedAt: string;
  counts: { login: number; aws: number } | null;
}

/** GET /claude/connection, which never carries the key. */
export async function readClaudeConnection(): Promise<ClaudeConnectionView> {
  return devApi('/claude/connection');
}

/**
 * Choose the login, or check and save Claude Platform on AWS (`key` empty keeps the saved one). Answers `{ ok: false,
 * field, message }` when AWS did not take it, with nothing saved, or `{ ok: true, ...view }`.
 */
export async function saveClaudeConnection(body: { via: 'login' } | { via: 'aws'; key: string; workspace: string; region: string }): Promise<Json> {
  const answer = await devApi('/claude/connection', { method: 'POST', body: JSON.stringify(body) });

  // Kept: what else on the page draws the coding agent (Connections' row, the setup status) reads it again now.
  if (answer?.ok) {
    await import('./connect').then((m) => m.announceConnectionSaved('agent')).catch(() => undefined);
  }

  return answer;
}
