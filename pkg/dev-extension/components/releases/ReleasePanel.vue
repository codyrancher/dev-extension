<script>
/**
 * One release, as the Releases page's panel draws it (releases-view.mjs's releasesPanel): its status and the one
 * sentence that matters, linked to its evidence, the other failed checks under it, each said once, the planning
 * page's notes for it, three tiles, its milestones, its steps with their pull requests and tests, and the versions it
 * ships with their tags and images. It only looks: nothing here acts.
 */
import {
  Box, Card, Grid, Row, Stack, UiBadge, UiHeading, UiLink, UiList, UiRowTable, UiStatusLine, UiText,
} from '../../ui';
import { releasesBadge } from '../../releases-view.mjs';

export default {
  name: 'ReleasePanel',

  components: {
    Box, Card, Grid, Row, Stack, UiBadge, UiHeading, UiLink, UiList, UiRowTable, UiStatusLine, UiText,
  },

  props: {
    panel: {
      type:     Object,
      required: true,
    },
  },

  computed: {
    milestones() {
      return this.panel.milestones.map((m) => ({ ...m, key: m.key }));
    },
    versions() {
      return this.panel.versions.map((x) => ({ ...x, key: x.version }));
    },
  },

  methods: {
    releasesBadge,

    keyed(steps) {
      return steps.map((s) => ({ ...s, key: s.id }));
    },
  },
};
</script>

<template>
  <Card
    pad="5"
    gap="5"
    data-testid="release-panel"
  >
    <Stack gap="3">
      <Row
        align="start"
        gap="4"
      >
        <Stack
          gap="1"
          fill
        >
          <UiText
            size="sm"
            tone="muted"
          >
            {{ panel.project }}
          </UiText>
          <Row
            gap="3"
            align="baseline"
            wrap
          >
            <UiHeading
              :level="2"
              data-testid="release-panel-version"
            >
              {{ panel.version }}
            </UiHeading>
            <UiText
              v-if="panel.ga"
              tone="muted"
            >
              {{ panel.ga }}
            </UiText>
          </Row>
        </Stack>
        <UiBadge
          size="md"
          v-bind="releasesBadge(panel.tone)"
          data-testid="release-panel-status"
        >
          {{ panel.word }}
        </UiBadge>
      </Row>
      <UiText
        as="p"
        data-testid="release-panel-sentence"
      >
        <UiLink
          v-if="panel.sentenceHref"
          :href="panel.sentenceHref"
          external
        >
          {{ panel.sentence }}
        </UiLink>
        <template v-else>
          {{ panel.sentence }}
        </template>
      </UiText>
      <Stack
        v-if="panel.attention.length"
        gap="1"
        data-testid="release-panel-attention"
      >
        <UiStatusLine
          v-for="line in panel.attention"
          :key="line.text"
          state="warn"
        >
          <UiLink
            v-if="line.href"
            :href="line.href"
            external
          >
            {{ line.text }}
          </UiLink>
          <template v-else>
            {{ line.text }}
          </template>
        </UiStatusLine>
      </Stack>
      <UiList
        v-if="panel.notes.length"
        bullets
        label="Planning notes"
        data-testid="release-panel-notes"
      >
        <UiText
          v-for="(note, i) in panel.notes"
          :key="i"
          as="li"
          size="xs"
          tone="muted"
        >
          {{ note }}
        </UiText>
      </UiList>
      <UiText
        v-if="panel.earlier"
        as="p"
        size="sm"
        tone="muted"
      >
        {{ panel.earlier }}
      </UiText>
    </Stack>

    <Grid
      cols="3"
      gap="4"
    >
      <Box
        v-for="tile in panel.tiles"
        :key="tile.label"
        tone="subtle"
        radius="card"
        pad="4"
      >
        <Stack gap="1">
          <UiText
            size="xs"
            tone="muted"
          >
            {{ tile.label }}
          </UiText>
          <UiText
            size="lg"
            weight="semibold"
          >
            {{ tile.value }}
          </UiText>
          <UiText
            v-if="tile.note"
            size="xs"
            tone="muted"
          >
            {{ tile.note }}
          </UiText>
        </Stack>
      </Box>
    </Grid>

    <Stack gap="2">
      <UiHeading :level="3">
        Milestones
      </UiHeading>
      <UiRowTable
        :columns="['minmax(150px, 1.2fr)', 'minmax(110px, 1fr)', 'minmax(0, 1.4fr)', 'auto']"
        :rows="milestones"
        label="Milestones"
      >
        <template #cell="{ row, col }">
          <UiText
            v-if="col === 0"
            weight="semibold"
          >
            {{ row.name }}
          </UiText>
          <UiText v-else-if="col === 1">
            {{ row.date }}
          </UiText>
          <template v-else-if="col === 2">
            <UiLink
              v-if="row.proof.href"
              :href="row.proof.href"
              external
            >
              {{ row.proof.text }}
            </UiLink>
            <UiText
              v-else
              tone="muted"
            >
              {{ row.proof.text }}
            </UiText>
          </template>
          <UiBadge
            v-else
            v-bind="releasesBadge(row.tone)"
          >
            {{ row.word }}
          </UiBadge>
        </template>
      </UiRowTable>
    </Stack>

    <Stack gap="2">
      <UiHeading :level="3">
        Steps
      </UiHeading>
      <Stack
        v-for="group in panel.groups"
        :key="group.id"
        gap="1"
      >
        <UiHeading
          :level="4"
          tone="muted"
        >
          {{ group.name }}
        </UiHeading>
        <UiRowTable
          :columns="['minmax(200px, 1.6fr)', 'minmax(110px, 1fr)', 'minmax(110px, 1fr)', 'auto']"
          :rows="keyed(group.steps)"
          :label="`${ group.name } steps`"
        >
          <template #cell="{ row, col }">
            <Stack
              v-if="col === 0"
              gap="1"
            >
              <UiText weight="semibold">
                {{ row.number }} {{ row.name }}
              </UiText>
              <UiText
                size="xs"
                tone="muted"
              >
                {{ row.what }}
              </UiText>
              <UiText
                v-if="row.reason"
                size="xs"
                :tone="row.reasonTone"
                weight="semibold"
              >
                {{ row.reason }}
              </UiText>
            </Stack>
            <UiLink
              v-else-if="col === 1 && row.pr"
              :href="row.prHref"
              external
            >
              {{ row.pr }}
            </UiLink>
            <Stack
              v-else-if="col === 1"
              gap="1"
            >
              <UiLink
                :href="row.fileHref"
                external
              >
                {{ row.file }}
              </UiLink>
              <UiText
                v-if="row.prNote"
                size="xs"
                tone="muted"
              >
                {{ row.prNote }}
              </UiText>
            </Stack>
            <template v-else-if="col === 2">
              <UiLink
                v-if="row.tests && row.testsHref"
                :href="row.testsHref"
                external
              >
                {{ row.tests }}
              </UiLink>
              <UiText
                v-else
                size="sm"
                tone="muted"
              >
                {{ row.tests }}
              </UiText>
            </template>
            <UiBadge
              v-else
              v-bind="releasesBadge(row.tone)"
              :data-testid="`release-step-${ row.id }`"
            >
              {{ row.word }}
            </UiBadge>
          </template>
        </UiRowTable>
      </Stack>
    </Stack>

    <Stack gap="2">
      <UiHeading :level="3">
        Versions
      </UiHeading>
      <UiRowTable
        :columns="['minmax(160px, 1fr)', 'minmax(0, 3fr)']"
        :rows="versions"
        label="Versions"
      >
        <template #cell="{ row, col }">
          <Stack
            v-if="col === 0"
            gap="1"
          >
            <UiText weight="semibold">
              {{ row.version }}
            </UiText>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ row.category }}
            </UiText>
          </Stack>
          <Row
            v-else
            gap="2"
            wrap
            justify="end"
          >
            <template
              v-for="badge in row.badges"
              :key="badge.key"
            >
              <UiLink
                v-if="badge.href"
                :href="badge.href"
                external
              >
                <UiBadge
                  v-bind="releasesBadge(badge.tone)"
                  dot
                  :title="badge.title"
                >
                  {{ badge.text }}
                </UiBadge>
              </UiLink>
              <UiBadge
                v-else
                v-bind="releasesBadge(badge.tone)"
                dot
                :title="badge.title"
              >
                {{ badge.text }}
              </UiBadge>
            </template>
          </Row>
        </template>
      </UiRowTable>
    </Stack>
  </Card>
</template>
