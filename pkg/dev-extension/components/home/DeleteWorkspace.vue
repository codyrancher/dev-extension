<script>
// A Next up card's Delete workspace… (next-up.mjs `workspace-merged`): what the workspace holds that GitHub does not is
// read first (workspace-holds.mjs), then the question every delete asks, with what would be lost said in it, and the
// delete runs with the dialog up and spinning (components/ask.ts). My Work suggests this delete, so it is the one that
// checks. The widget holds this by a ref; a component of its own, since the widget has an `asking` of its own.
import { UiDialog } from '../../ui';
import ask from '../ask';
import { deleteWorkspace, devApiSaid } from '../../api';
import { deleteQuestionWith } from '../../workspace-holds.mjs';

export default {
  name: 'DeleteWorkspace',

  components: { UiDialog },

  mixins: [ask],

  methods: {
    /**
     * Whether workspace `name` was deleted: false when the person kept it. `title` is what the question calls it, and
     * `about` is its merged pull request, `{ repo, pr }`.
     */
    async remove(name, title, about) {
      // Loaded on the press: nothing of the workspace tools is fetched while nobody deletes one.
      const { workspaceHolds } = await import('../../workspace-tools');
      const holds = await workspaceHolds(name, about);

      return this.askQuestion({
        ...deleteQuestionWith(title, holds),
        // Gone already (deleted in another tab) is what was asked for.
        work:   () => deleteWorkspace(this.$store, name).catch((e) => (devApiSaid(e, 404) ? null : Promise.reject(e))),
        failed: (e) => `It was not deleted: ${ e?.message || e }`,
      });
    },
  },
};
</script>

<template>
  <UiDialog
    v-if="asking"
    v-bind="asking.question"
    data-testid="next-up-delete-dialog"
    @confirm="asking.answer(true, $event)"
    @cancel="asking.answer(false)"
  />
</template>
