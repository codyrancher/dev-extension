// How many dialogs are open over a page modal (DevModal `size="page"`, WorkspaceModal), shared by DevModal, which
// counts itself in and out, and WorkspaceModal, which gives each dialog stacked inside it a history entry of its own
// so Back closes one layer at a time (nextup-workspace-modal.md §1.4), however the page inside opened it.
import { reactive } from 'vue';

export const modalStack = reactive({
  /** `page` modals open. */
  pages:  0,
  /** Other dialogs open over one of them: a workspace's Findings, its pull request, a dialog of its own. */
  inPage: 0,
  /** Every DevModal open, of any size: a busy button under one draws idle (`behindDialog`). */
  dialogs: 0,
  /**
   * A phone's nav is open (AppShell), drawn over every dialog already up: those are inert under it, so its keys, its
   * focus and a screen reader are the nav's. A dialog opened while it is open closes it (DevModal's `created`).
   */
  navOpen: false,
});

/**
 * Whether `el` is a control under an open dialog rather than in one. A button whose press opened a sheet stayed busy,
 * its spinner turning behind the veil for as long as the sheet was open (the fresh-install test, L2: Connect GitHub);
 * UiButton and UiSplitButton draw it idle while this is so, and busy again if the work is still running once it closes.
 */
export function behindDialog(el: unknown): boolean {
  const node = el as { closest?: (selector: string) => Element | null } | null;

  return modalStack.dialogs > 0 && !!node?.closest && !node.closest('[role="dialog"], [role="alertdialog"]');
}
