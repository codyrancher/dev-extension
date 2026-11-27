// How many dialogs are open over a page modal (DevModal `size="page"`, WorkspaceModal), shared by DevModal, which
// counts itself in and out, and WorkspaceModal, which gives each dialog stacked inside it a history entry of its own
// so Back closes one layer at a time (nextup-workspace-modal.md §1.4), however the page inside opened it.
import { reactive } from 'vue';

export const modalStack = reactive({
  /** `page` modals open. */
  pages:  0,
  /** Other dialogs open over one of them: a workspace's Findings, its pull request, a dialog of its own. */
  inPage: 0,
});
