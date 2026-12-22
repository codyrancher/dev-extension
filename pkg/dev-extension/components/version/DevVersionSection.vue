<script>
// Settings → Dev version (onboarding P5, U4, the design's section 2): the one place for versions. A head row (the
// version, its status in words, when Rancher last checked, one split button), then what the state needs: what a newer
// version changes, the update's progress row by row, going back, a failure in plain words with its fix last, and
// Version history. Administrators get the actions; members the same facts and, where they can help, Copy a note.
// The words are release-updates.mjs's; the reads and presses release-updates.ts's. Deep links: #dev-version and
// #dev-version-history. `?update=<id>` draws a preview state and changes nothing else.
import {
  Row, Section, Spacer, Stack, UiDisclosure, UiIcon, UiLink, UiList, UiListRow, UiProgressBar, UiStatusLine, UiText,
} from '../../ui';
import SetupAction from '../setup/SetupAction.vue';
import ReleaseList from './ReleaseList.vue';
import { NarrowMixin } from '../../design/narrow';
import {
  updates, updatesView, watchUpdates, runVersionAction, versionSheet, RANCHER_PAGES, countRunningConversations,
} from '../../release-updates';

const STATUS = {
  ok: 'ok', running: 'running', warn: 'warn', error: 'error', info: 'info',
};

export default {
  name: 'DevVersionSection',

  components: {
    Row, Section, Spacer, Stack, UiDisclosure, UiIcon, UiLink, UiList, UiListRow, UiProgressBar, UiStatusLine, UiText, SetupAction, ReleaseList,
  },

  mixins: [NarrowMixin],

  data() {
    return {
      updates, sheet: versionSheet, said: '', saidTimer: null,
    };
  },

  computed: {
    preview() {
      return String(this.$route?.query?.update || '');
    },

    view() {
      // Read so the view follows the clock and every read (release-updates.ts keeps them reactive).
      void this.updates.now;

      return updatesView(this.preview);
    },

    face() {
      return this.view.face;
    },

    busy() {
      return !!this.view.busy || (!!this.updates.busy && !!this.face && [this.face.id, 'update', 'check', 'resume', 'go-back', 'retry-back', 'recheck', 'bundle-back', 'finish-back'].includes(this.updates.busy));
    },

    historyOpen() {
      return this.sheet.historyOpen || this.preview === 'history';
    },

    exactChecked() {
      return this.updates.repo?.checkedAt ? new Date(this.updates.repo.checkedAt).toLocaleString() : '';
    },
  },

  watch: {
    /** An offer is on screen: how many conversations an agent restart would stop is read now (U17), and at the press. */
    'view.target'(target) {
      if (target && this.updates.role === 'admin' && !this.preview) {
        countRunningConversations().catch(() => undefined);
      }
    },
  },

  mounted() {
    watchUpdates();
    if (window.location.hash === '#dev-version-history') {
      this.sheet.historyOpen = true;
    }
  },

  beforeUnmount() {
    clearTimeout(this.saidTimer);
  },

  methods: {
    statusOf(block) {
      return STATUS[block.state] || 'info';
    },

    agentState(block) {
      return block.tone === 'attention' ? 'warn' : 'info';
    },

    rowState(row) {
      return {
        ready: 'ok', running: 'running', slow: 'warn', failed: 'error', pending: 'idle', same: 'info',
      }[row.status] || 'idle';
    },

    objectHref(row) {
      return row.object ? RANCHER_PAGES.object(row) : '';
    },

    async pick(id, row = {}) {
      if (this.preview) {
        return;
      }
      const caret = (this.view.caret || []).find((r) => r.id === id) || {};

      try {
        const said = await runVersionAction(id, this.view, { ...caret, ...row });

        if (said) {
          this.said = said;
          clearTimeout(this.saidTimer);
          this.saidTimer = setTimeout(() => {
            this.said = '';
          }, 2000);
        }
      } catch (e) {
        this.updates.error = e?.message || String(e);
      }
    },
  },
};
</script>

<template>
  <Section
    id="dev-version"
    variant="label"
    level="4"
    title="Workbench version"
    data-testid="settings-dev-version"
    :data-state="view.state"
  >
    <Stack gap="4">
      <UiListRow
        as="div"
        data-testid="dev-version-head"
      >
        <template #title>
          <Row
            gap="3"
            align="baseline"
            wrap
          >
            <UiText weight="semibold">
              {{ view.name }}
            </UiText>
            <UiText
              size="md"
              :tone="view.tone"
              data-testid="dev-version-status"
            >
              {{ view.statusText }}
            </UiText>
          </Row>
        </template>
        <template
          v-if="view.second.length"
          #meta
        >
          <UiText
            size="sm"
            tone="muted"
            :title="exactChecked"
            data-testid="dev-version-second"
          >
            {{ view.second.join(' · ') }}
          </UiText>
        </template>
        <template
          v-if="face && !narrow"
          #actions
        >
          <SetupAction
            bare
            :face="face"
            :menu="view.caret"
            :variant="face.variant || 'secondary'"
            :busy="busy"
            :done="!!said"
            :done-label="said"
            :pulse="!!view.pulse"
            about="Workbench version"
            testid="dev-version-face"
            @pick="pick"
          />
        </template>
      </UiListRow>

      <template
        v-for="(block, n) in view.blocks"
        :key="`${ block.kind }-${ n }`"
      >
        <Stack
          v-if="block.kind === 'releases'"
          gap="2"
          data-testid="dev-version-releases"
        >
          <UiText
            size="sm"
            weight="semibold"
            tone="muted"
          >
            {{ block.label }}
          </UiText>
          <ReleaseList
            :releases="block.releases"
            :label="block.label"
          />
        </Stack>
        <UiText
          v-else-if="block.kind === 'note'"
          size="sm"
          tone="muted"
          data-testid="dev-version-note"
        >
          {{ block.text }}
        </UiText>
        <UiStatusLine
          v-else-if="block.kind === 'agent'"
          :state="agentState(block)"
          :strong="block.tone === 'attention'"
          data-testid="dev-version-agent"
        >
          {{ block.text }}
        </UiStatusLine>
        <UiStatusLine
          v-else-if="block.kind === 'status'"
          :state="statusOf(block)"
          :strong="block.strong || block.state === 'ok'"
          :data-testid="`dev-version-line${ block.id ? `-${ block.id }` : '' }`"
        >
          {{ block.text }}
          <template
            v-if="block.quote"
            #quote
          >
            {{ block.quote }}
          </template>
          <template
            v-if="block.fix || block.sub"
            #fix
          >
            {{ block.fix || block.sub }}
          </template>
        </UiStatusLine>
        <Stack
          v-else-if="block.kind === 'rows'"
          gap="3"
          data-testid="dev-version-rows"
        >
          <UiText>{{ block.title }}</UiText>
          <Stack gap="1">
            <Row
              gap="3"
              wrap
            >
              <UiText
                size="sm"
                tone="muted"
              >
                {{ block.counter }}
              </UiText>
              <Spacer />
              <UiText
                size="sm"
                tone="muted"
              >
                {{ block.elapsed }}
              </UiText>
            </Row>
            <UiProgressBar
              :value="Math.round(block.progress * 100)"
              :max="100"
            />
          </Stack>
          <UiList :label="block.title">
            <UiListRow
              v-for="row in block.rows"
              :key="row.id"
              :state="rowState(row)"
              :muted="row.status === 'same'"
              :data-row="row.id"
              :data-status="row.status"
              data-testid="dev-version-row"
            >
              <template #title>
                <Row
                  gap="2"
                  align="baseline"
                  wrap
                >
                  <UiText weight="medium">
                    {{ row.label }}
                  </UiText>
                  <UiText
                    size="sm"
                    :tone="row.status === 'slow' ? 'attention' : row.status === 'failed' ? 'error' : 'muted'"
                  >
                    {{ row.words }}
                  </UiText>
                </Row>
              </template>
              <template
                v-if="row.object"
                #actions
              >
                <UiLink
                  :href="objectHref(row)"
                  external
                  :title="`Open ${ row.object } in Rancher`"
                >
                  <Row
                    gap="1"
                    align="center"
                  >
                    <UiText
                      size="sm"
                      tone="accent"
                    >
                      See it in Rancher
                    </UiText>
                    <UiIcon
                      name="icon-external-link"
                      size="xs"
                      tone="accent"
                    />
                  </Row>
                </UiLink>
              </template>
              <template
                v-if="row.failure || row.under"
                #detail
              >
                <UiStatusLine
                  :state="row.failure ? 'error' : 'warn'"
                  :spoken="''"
                  strong
                >
                  {{ row.failure ? row.failure.what : row.under }}
                  <template
                    v-if="row.failure && row.failure.quote"
                    #quote
                  >
                    {{ row.failure.quote }}
                  </template>
                  <template
                    v-if="row.failure"
                    #fix
                  >
                    {{ row.failure.fix }}
                  </template>
                </UiStatusLine>
              </template>
            </UiListRow>
          </UiList>
          <UiText
            v-if="block.foot"
            size="sm"
            tone="muted"
          >
            {{ block.foot }}
          </UiText>
        </Stack>
      </template>

      <UiStatusLine
        v-if="view.problem"
        :state="view.problem.tone === 'error' ? 'error' : view.problem.tone === 'warn' ? 'warn' : 'info'"
        strong
        :data-testid="`dev-version-problem-${ view.problem.id }`"
      >
        {{ view.problem.text }}
        <template
          v-if="view.problem.quote"
          #quote
        >
          {{ view.problem.quote }}
        </template>
        <template #fix>
          {{ view.problem.fix }}
        </template>
      </UiStatusLine>

      <UiText
        v-if="updates.error"
        size="sm"
        tone="error"
        role="alert"
        data-testid="dev-version-error"
      >
        {{ updates.error }}
      </UiText>

      <SetupAction
        v-if="face && narrow"
        bare
        :face="face"
        :menu="view.caret"
        :variant="face.variant || 'secondary'"
        :busy="busy"
        :done="!!said"
        :done-label="said"
        :pulse="!!view.pulse"
        about="Workbench version"
        testid="dev-version-face"
        @pick="pick"
      />

      <UiDisclosure
        id="dev-version-history"
        :open="historyOpen"
        data-testid="dev-version-history"
        @update:open="(v) => { sheet.historyOpen = v; }"
      >
        <template #summary>
          Version history
        </template>
        <Stack gap="2">
          <ReleaseList
            :releases="view.history"
            label="Version history"
          />
          <UiText
            v-if="view.dropped"
            size="sm"
            tone="muted"
          >
            {{ view.dropped }}
          </UiText>
        </Stack>
      </UiDisclosure>
    </Stack>
  </Section>
</template>
