<script>
// The files of a change as rows, for Next up's sheets (decision-sources.md §2.10, §2.11, §2.14): the path in
// mono with its +/−, and one press opens that file's diff under it. A long change shows its first
// FILES_SHOWN files until "Show N more", so a hundred-file change is not a hundred controls in the sheet.
import {
  Box, Row, Spacer, Stack, UiButton, UiDisclosure, UiText,
} from '../../../ui';
import { UiCodeLines } from '../../../ui/code';
import { patchRows, churn, FILES_SHOWN } from './next-up-sheets.mjs';

export default {
  name: 'NextUpFileRows',

  components: {
    Box, Row, Spacer, Stack, UiButton, UiDisclosure, UiText, UiCodeLines,
  },

  props: {
    /** `{ path, additions, deletions, patch }` per file: a PR's files or a workspace's change. */
    files: {
      type:    Array,
      default: () => [],
    },
    /** What the list is, for assistive technology. */
    label: {
      type:    String,
      default: 'Files changed',
    },
  },

  data() {
    return { open: '', all: false };
  },

  computed: {
    shown() {
      return this.all ? this.files : this.files.slice(0, FILES_SHOWN);
    },

    hidden() {
      return this.all ? 0 : Math.max(0, this.files.length - FILES_SHOWN);
    },
  },

  methods: {
    churnOf(file) {
      return churn(file.additions, file.deletions);
    },

    rowsOf(file) {
      return patchRows(file.patch);
    },

    toggle(path) {
      this.open = this.open === path ? '' : path;
    },
  },
};
</script>

<template>
  <Stack
    gap="1"
    role="group"
    :aria-label="label"
    data-testid="next-up-files"
  >
    <UiDisclosure
      v-for="file in shown"
      :key="file.path"
      row
      :open="open === file.path"
      @toggle="toggle(file.path)"
    >
      <template #summary>
        <Row
          gap="2"
          align="center"
        >
          <UiText
            mono
            size="sm"
            truncate
            :title="file.path"
          >
            {{ file.path }}
          </UiText>
          <Spacer />
          <UiText
            size="sm"
            tone="muted"
            nowrap
          >
            {{ churnOf(file) }}
          </UiText>
        </Row>
      </template>
      <Box
        scroll="x"
        bordered
        radius="card"
      >
        <UiCodeLines
          v-if="file.patch"
          :rows="rowsOf(file)"
          :wrap="false"
          :label="file.path"
        />
        <UiText
          v-else
          size="sm"
          tone="muted"
        >
          No text diff (a binary file, or too large to show).
        </UiText>
      </Box>
    </UiDisclosure>
    <Row
      v-if="hidden"
      gap="2"
    >
      <UiButton
        variant="link"
        size="small"
        @click="all = true"
      >
        Show {{ hidden }} more file{{ hidden === 1 ? '' : 's' }}
      </UiButton>
    </Row>
  </Stack>
</template>
