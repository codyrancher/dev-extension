<script>
// My Work's setup card says when no agent can start for want of skills (the fresh-install test, B3): a new Rancher's
// only word of it was Settings → Skills, which nothing pointed at. It is Settings' own Skills row, with its sheet, drawn
// here while the row says "Agents cannot start"; once the person changes the repository from it, it stays, saying how
// that went, until the next visit.
//
// It is drawn once GitHub is connected, and a read in the moment after Connect GitHub can still find Workbench's
// services without the token (2026-12-01b, N1): that row said "Connect GitHub first" until a reload. Such a read shows
// nothing and is read again every few seconds (skills-row.mjs, skillsNoticeAfter), and GitHub being saved again or My
// Work's Refresh reads it again too.
import { Stack } from '../../ui';
import SkillsRow from '../connect/SkillsRow.vue';
import { listSkills } from '../../skills';
import { onConnectionSaved } from '../../connect';
import { home } from '../../home/home-data';
import { skillsNoticeAfter, skillsRowPreview, SKILLS_NOTICE_RETRY_MS } from '../../skills-row.mjs';

export default {
  name: 'HomeSkillsNotice',

  components: { Stack, SkillsRow },

  data() {
    return {
      shown: false, state: null, kept: false, since: Date.now(), reading: false, again: false,
    };
  },

  computed: {
    refreshes() {
      return home.refreshes;
    },
  },

  watch: {
    refreshes() {
      this.restart();
    },
  },

  mounted() {
    this.read();
    this.stopSaved = onConnectionSaved((id) => {
      if (id === 'github') {
        this.restart();
      }
    });
  },

  beforeUnmount() {
    this.stopSaved?.();
    clearTimeout(this.timer);
    this.gone = true;
  },

  methods: {
    /** Read again now, with the wait for the token starting over. */
    restart() {
      this.since = Date.now();
      this.read();
    },

    async read() {
      if (this.reading) {
        this.again = true;

        return;
      }
      clearTimeout(this.timer);
      this.reading = true;
      let state = skillsRowPreview(typeof window === 'undefined' ? '' : window.location.search);

      try {
        if (!state) {
          try {
            state = { answer: await listSkills(), failure: null };
          } catch (e) {
            state = { answer: null, failure: { status: Number(e?.status) || 0, message: String(e?.message || e) } };
          }
        }
      } finally {
        this.reading = false;
      }
      if (this.gone) {
        return;
      }
      const next = skillsNoticeAfter(state, { kept: this.kept, since: this.since });

      this.state = state;
      this.shown = next.shown;
      if (this.again) {
        this.again = false;
        this.read();
      } else if (next.retry) {
        this.timer = setTimeout(() => this.read(), SKILLS_NOTICE_RETRY_MS);
      }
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
    <SkillsRow
      :held="state"
      @saved="kept = true"
    />
  </Stack>
</template>
