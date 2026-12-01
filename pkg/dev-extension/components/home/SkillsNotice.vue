<script>
// My Work's setup card says when no agent can start for want of skills (the fresh-install test, B3): a new Rancher's
// only word of it was Settings → Skills, which nothing pointed at. It is Settings' own Skills row, with its sheet, drawn
// here while the row says "Agents cannot start" when this page opened; once a repository is chosen it stays, saying
// Ready, until the next visit. Read once on mount and again when GitHub is connected, which is what the read needs.
import { Stack } from '../../ui';
import SkillsRow from '../connect/SkillsRow.vue';
import { listSkills } from '../../skills';
import { onConnectionSaved } from '../../connect';
import { skillsRowOf, skillsRowOnMyWork, skillsRowPreview } from '../../skills-row.mjs';

export default {
  name: 'HomeSkillsNotice',

  components: { Stack, SkillsRow },

  data() {
    return { shown: false };
  },

  mounted() {
    this.read();
    this.stopSaved = onConnectionSaved((id) => {
      if (id === 'github') {
        this.read();
      }
    });
  },

  beforeUnmount() {
    this.stopSaved?.();
  },

  methods: {
    async read() {
      if (this.shown) {
        return;
      }
      const preview = skillsRowPreview(typeof window === 'undefined' ? '' : window.location.search);
      let state = preview;

      if (!state) {
        try {
          state = { answer: await listSkills(), failure: null };
        } catch (e) {
          state = { answer: null, failure: { status: Number(e?.status) || 0, message: String(e?.message || e) } };
        }
      }
      this.shown = skillsRowOnMyWork(skillsRowOf(state));
    },
  },
};
</script>

<template>
  <Stack
    v-if="shown"
    gap="2"
    data-testid="home-skills-notice"
  >
    <SkillsRow />
  </Stack>
</template>
