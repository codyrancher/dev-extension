/**
 * Create Workspace, as a dialog over whatever page asked for it.
 *
 * It was a page of its own (`/create`), so making a workspace took the person away from where they
 * were - the workspace they were in, My Work, the list - and back again. The dialog is mounted once,
 * by the product's shell (pages/DevShell.vue), and anything that wants it calls `openCreateWorkspace`.
 */
import { reactive } from 'vue';

/** What the shell's dialog is showing: whether it is open, and what it was opened with. */
export const createWorkspaceAsk = reactive({
  open: false,
  /** A name to start from, `issue-123`; '' for an empty box. */
  name: '',
  /** An App to start from, by id; '' for the usual one. */
  app:  '',
  /** Bumped on every open, so a second open starts from a fresh form rather than the last one. */
  seq:  0,
});

export function openCreateWorkspace({ name = '', app = '' }: { name?: string; app?: string } = {}): void {
  Object.assign(createWorkspaceAsk, {
    open: true, name, app, seq: createWorkspaceAsk.seq + 1,
  });
}

export function closeCreateWorkspace(): void {
  createWorkspaceAsk.open = false;
}
