<script>
// Settings → Skills (onboarding P4, design 7.1 and 7.2): where the agents' skills come from (the default the
// published chart names, or the repository chosen on this Rancher), whether they can be used, and the sheet that
// changes the choice. The row is ConnectionRow's shape; its words are skills-row.mjs's. A repository that fails the
// check is not kept: the earlier value is written back and the sheet says why.
import {
  Row, Stack, UiField, UiInput, UiList, UiModal, UiResultLine, UiSplitButton, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import ConnectionRow from './ConnectionRow.vue';
import { listSkills } from '../../skills';
import { devSettings } from '../../dev-settings.mjs';
import { skillsGateMissing } from '../../skills-gate.mjs';
import { saveClusterSetting } from '../../connect';
import { DEV_PRODUCT, BLANK_CLUSTER, SKILLS_ROUTE } from '../../config/constants';
import {
  skillsRowOf, skillsRowRepoOk, skillsRowSaved, skillsRowRefused, skillsRowPreview, SKILLS_ROW_COPY,
} from '../../skills-row.mjs';

export default {
  name: 'SkillsRow',

  components: {
    Row, Stack, UiField, UiInput, UiList, UiModal, UiResultLine, UiSplitButton, UiText, ConnectionRow,
  },

  mixins: [NarrowMixin],

  props: {
    /** A read the host made already, `{ answer, failure }` (My Work's notice): drawn rather than read again. */
    held: { type: Object, default: null },
  },

  emits: ['saved'],

  data() {
    return {
      answer: null, failure: null, busy: false, sheet: false, text: '', result: null, checking: false, copy: SKILLS_ROW_COPY,
    };
  },

  computed: {
    row() {
      return skillsRowOf({ answer: this.answer, failure: this.failure });
    },

    sheetTitle() {
      return this.answer?.repo || this.failure?.status !== 409 ? 'Change the skills repository' : 'Choose a skills repository';
    },

    sheetCaret() {
      const def = this.answer?.default || '';

      return [
        ...(def && def !== this.answer?.repo ? [{ id: 'use-default', label: `Use the default (${ def })` }] : []),
        { id: 'cancel', label: 'Not now' },
      ];
    },
  },

  watch: {
    held(state) {
      if (state) {
        this.take(state);
      }
    },
  },

  mounted() {
    if (this.held) {
      this.take(this.held);
    } else {
      this.read();
    }
  },

  methods: {
    /** A read made elsewhere, as read() would have kept it. */
    take({ answer = null, failure = null }) {
      this.answer = answer && !answer.repo ? { ...answer, repo: devSettings().skillsRepo || '', source: devSettings().skillsRepo ? 'chosen' : '' } : answer;
      this.failure = answer ? null : failure;
    },

    async read(check = false) {
      // `?skills-preview=none` draws a Rancher with no skills repository, for captures (skills-row.mjs); it reads nothing.
      const preview = skillsRowPreview(typeof window === 'undefined' ? '' : window.location.search);

      if (preview) {
        this.answer = preview.answer;
        this.failure = preview.failure;

        return;
      }
      this.busy = true;
      try {
        const answer = await listSkills(check);

        // A dev-api from before this release does not say which repository: the cluster's setting is it.
        this.answer = answer.repo ? answer : { ...answer, repo: devSettings().skillsRepo || '', source: devSettings().skillsRepo ? 'chosen' : '' };
        this.failure = null;
      } catch (e) {
        this.answer = null;
        this.failure = { status: Number(e?.status) || 0, message: String(e?.message || e) };
      } finally {
        this.busy = false;
      }
    },

    pick(id) {
      if (id === 'open') {
        this.$router.push({ name: SKILLS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } }).catch(() => {});
      } else if (id === 'check') {
        this.read(true);
      } else if (id === 'change') {
        // With none chosen, the field starts at the default the published chart names, when it names one (B3).
        this.text = this.answer?.repo || this.answer?.default || '';
        this.result = null;
        this.sheet = true;
      } else if (id === 'use-default') {
        this.save('');
      } else if (id === 'github' && this.row.repo) {
        window.open(`https://github.com/${ this.row.repo }`, '_blank', 'noopener');
      }
    },

    sheetPick(id) {
      if (id === 'cancel') {
        this.sheet = false;
      } else if (id === 'use-default') {
        this.save('');
      } else {
        this.save(this.text.trim());
      }
    },

    /**
     * Save `repo` ('' is the default), then check it the way a Start would: read now, with its layout and skills. A
     * repository that fails is not kept: the earlier value goes back.
     */
    async save(repo) {
      if (repo && !skillsRowRepoOk(repo)) {
        this.result = { tone: 'attention', text: SKILLS_ROW_COPY.enterRepo };

        return;
      }
      const before = this.answer?.source === 'chosen' ? this.answer.repo : '';

      this.checking = true;
      this.result = { tone: 'secondary', busy: true, text: `Checking ${ repo || this.answer?.default || 'the default' }…` };
      try {
        await saveClusterSetting('skillsRepo', repo);
        const answer = await listSkills(true);

        if (answer.failure) {
          throw Object.assign(new Error(answer.failure), { status: 502 });
        }
        // Every skill Dev's buttons run must be there (S5), or a Start would stop at once.
        const missing = skillsGateMissing(answer);

        if (missing.length) {
          throw Object.assign(new Error(''), { missing, status: 422 });
        }
        this.answer = answer;
        this.failure = null;
        this.result = { tone: 'done', text: skillsRowSaved(answer) };
        this.$emit('saved');
        setTimeout(() => {
          this.sheet = false;
        }, 1000);
      } catch (e) {
        const failure = { status: Number(e?.status) || 0, message: String(e?.message || e) };

        await saveClusterSetting('skillsRepo', before).catch(() => undefined);
        this.result = {
          tone: 'error',
          text: e?.missing ? `The skills in ${ repo || 'the default' } do not include ${ e.missing.join(', ') }, which Workbench's buttons run. Nothing was saved.` : skillsRowRefused(failure, repo),
        };
        await this.read();
      } finally {
        this.checking = false;
      }
    },
  },
};
</script>

<template>
  <Stack gap="2">
    <UiList label="Skills">
      <ConnectionRow
        :row="row"
        :busy="busy"
        @pick="pick"
      />
    </UiList>

    <!-- The change sheet (design 7.2): the connect sheet's shape, with no secret. -->
    <UiModal
      v-if="sheet"
      width="sm"
      :title="sheetTitle"
      testid="skills-change"
      @close="sheet = false"
    >
      <Stack gap="4">
        <UiText as="p">
          {{ copy.what }}
        </UiText>
        <UiText as="p">
          {{ copy.why }}
        </UiText>
        <UiText
          as="p"
          tone="secondary"
        >
          {{ copy.scope }}
        </UiText>
        <UiField :label="copy.field">
          <UiInput
            v-model="text"
            name="skills-repo"
            autocomplete="off"
            :placeholder="(answer && answer.default) || copy.placeholder"
            :aria-label="copy.field"
            data-testid="skills-change-input"
            @keydown.enter.prevent="save(text.trim())"
          />
        </UiField>
        <UiResultLine
          :tone="result ? result.tone : 'secondary'"
          :busy="!!(result && result.busy)"
          data-testid="skills-change-result"
        >
          <template v-if="result">
            {{ result.text }}
          </template>
        </UiResultLine>
      </Stack>
      <template #footer>
        <Row justify="end">
          <UiSplitButton
            variant="primary"
            :options="[{ id: 'save', label: 'Check and save' }]"
            :menu="sheetCaret"
            value="save"
            label="Check and save"
            :busy="checking"
            :block="narrow"
            testid="skills-change-save"
            @pick="sheetPick"
          >
            Check and save
          </UiSplitButton>
        </Row>
      </template>
    </UiModal>
  </Stack>
</template>
