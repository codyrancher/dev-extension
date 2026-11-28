<script>
// Releases, newest first (onboarding P5, the design's 2.2, 2.6 and 3): the version, its summary in plain words, and on
// the right its date or the mark of what it did here ("Running now", "Went back after 10 min"); under the summary,
// in a quiet box, a release's announcement or why it was gone back from. On a phone the date drops under the
// summary. Shared by Settings → Dev version, its Version history and the What changed sheet.
import {
  Box, Row, Spacer, Stack, UiList, UiListRow, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'ReleaseList',

  components: {
    Box, Row, Spacer, Stack, UiList, UiListRow, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** `[{ version, date, label, summary, title, body, mark, markTone, box }]`, newest first; `label` is the date in words. */
    releases: { type: Array, required: true },
    label: { type: String, default: 'Releases' },
  },

  methods: {
    side(r) {
      return r.mark || r.label || r.date || '';
    },
  },
};
</script>

<template>
  <UiList
    :label="label"
    data-testid="release-list"
  >
    <UiListRow
      v-for="r in releases"
      :key="r.version"
      as="li"
      :data-version="r.version"
      data-testid="release-row"
    >
      <template #title>
        <Row
          gap="3"
          align="baseline"
        >
          <UiText
            weight="semibold"
            nowrap
          >
            {{ r.version }}
          </UiText>
          <UiText>{{ r.summary }}</UiText>
          <template v-if="!narrow && side(r)">
            <Spacer />
            <UiText
              size="sm"
              :tone="r.markTone || 'muted'"
              nowrap
              data-testid="release-mark"
            >
              {{ side(r) }}
            </UiText>
          </template>
        </Row>
      </template>
      <template
        v-if="(narrow && side(r)) || r.body || r.box"
        #detail
      >
        <Stack gap="2">
          <UiText
            v-if="narrow && side(r)"
            size="sm"
            :tone="r.markTone || 'muted'"
            data-testid="release-mark"
          >
            {{ side(r) }}
          </UiText>
          <Box
            v-if="r.body || r.box"
            tone="sunk"
            bordered
            radius="ctl"
            pad="3"
            data-testid="release-box"
          >
            <Stack gap="1">
              <UiText
                v-if="r.title && r.body"
                size="sm"
                weight="semibold"
              >
                {{ r.title }}
              </UiText>
              <UiText
                size="sm"
                tone="secondary"
              >
                {{ r.body || r.box }}
              </UiText>
            </Stack>
          </Box>
        </Stack>
      </template>
    </UiListRow>
  </UiList>
</template>
