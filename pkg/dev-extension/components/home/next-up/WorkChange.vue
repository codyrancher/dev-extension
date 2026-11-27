<script>
// Finished work with no pull request, for Next up's sheet (decision-sources.md §2.10): the issue it fixes, and
// what is on the branch as files with their +/−, each opening its diff. One read of the checkout (the Review
// tab's own script, branch-review.mjs), through the workspace's pod; the decision, letting the agent open the
// PR, is the sheet's footer.
import { Stack, UiBanner, UiSkeleton, UiText } from '../../../ui';
import { readInWorkspace } from '../../../workspace-tools';
import { workspaceWorkdir } from '../../../config/constants';
import { changeScript, parseChange } from '../../../branch-review.mjs';
import { churn } from './next-up-sheets.mjs';
import FileRows from './FileRows.vue';

export default {
  name: 'NextUpWorkChange',

  components: {
    Stack, UiBanner, UiSkeleton, UiText, FileRows,
  },

  props: {
    workspace: {
      type:     String,
      required: true,
    },
    /** What the work fixes, said first ("Fixes: <issue title>"). */
    fixes: {
      type:    String,
      default: '',
    },
  },

  data() {
    return {
      files: [], loading: true, error: '',
    };
  },

  computed: {
    size() {
      const added = this.files.reduce((n, f) => n + (Number(f.additions) || 0), 0);
      const removed = this.files.reduce((n, f) => n + (Number(f.deletions) || 0), 0);

      return `${ this.files.length } file${ this.files.length === 1 ? '' : 's' } changed, ${ churn(added, removed) }`;
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      try {
        const change = parseChange(await readInWorkspace(this.workspace, changeScript({ dir: workspaceWorkdir(this.workspace) })));

        this.files = change.noRepo ? [] : (change.files || []);
        this.error = change.noRepo ? 'The workspace has no checkout yet.' : '';
      } catch (e) {
        this.error = `The change in ${ this.workspace } could not be read: ${ e?.message || e }`;
      } finally {
        this.loading = false;
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-change"
  >
    <UiText
      v-if="fixes"
      size="md"
    >
      Fixes: {{ fixes }}
    </UiText>
    <UiBanner
      v-if="error"
      color="error"
    >
      {{ error }}
    </UiBanner>
    <UiSkeleton
      v-if="loading"
      width="80%"
    />
    <template v-else-if="files.length">
      <UiText
        size="sm"
        tone="muted"
      >
        {{ size }}
      </UiText>
      <FileRows
        :files="files"
        label="What is on the branch"
      />
    </template>
    <UiText
      v-else-if="!error"
      as="p"
      tone="muted"
    >
      Nothing is changed on the branch.
    </UiText>
  </Stack>
</template>
