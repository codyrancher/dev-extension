<script>
// What's new, from the Workbench menu in every tab (whats-new.mjs; tour-play.ts plays a tour): the tour of what the
// version installed here changed, for everyone, with how many steps, when it was saved, the two versions it compares,
// and Play. The Live build's own tour is not here: it is Current Live changes, in a Live tab (LiveTourRow.vue). Playing
// one closes the sheet first, so the tour has the page. The tour this browser has not played yet says New
// (whats-new.mjs, tour-play.ts playedTours).
import { isAdminUser } from '@shell/store/type-map';
import {
  Stack, Row, Box, Spacer, UiModal, UiText, UiButton, UiBadge, UiEmptyState, UiLoading
} from '../../ui';
import { CHANNEL } from '../../channel';
import { OUR_VERSION } from '../../api';
import { releaseNotice } from '../../release-notice';
import { tourPlaysIn } from '../../tour-format.mjs';
import { whatsNewTours, unplayedWhatsNew } from '../../whats-new.mjs';
import {
  listTours, fetchTour, tourProblem, playTour, playedTours
} from '../../tour-play';

export default {
  name: 'WhatsNewSheet',

  components: {
    Stack, Row, Box, Spacer, UiModal, UiText, UiButton, UiBadge, UiEmptyState, UiLoading,
  },

  emits: ['close'],

  data() {
    return {
      all: null, failed: false, opening: '', problem: {}, played: playedTours,
    };
  },

  computed: {
    /** An admin, as the Live section asks it: the shell's flag first, since isAdminUser throws before the store is ready. */
    admin() {
      if (!this.$store.state?.managementReady) {
        return false;
      }
      try {
        return !!isAdminUser(this.$store.getters);
      } catch (e) {
        return false;
      }
    },

    installed() {
      return releaseNotice.installed || OUR_VERSION;
    },

    tours() {
      return this.all === null ? null : whatsNewTours(this.all, { installed: this.installed });
    },

    /** The tour this browser has not played yet, which says New; '' when there is none. */
    unplayed() {
      return this.all === null ? '' : unplayedWhatsNew(this.all, { installed: this.installed, played: this.played.ids });
    },

    emptyTitle() {
      return this.failed ? 'The tours could not be read just now' : `No tour of what's new in ${ this.installed } yet`;
    },

    emptyText() {
      if (this.failed) {
        return 'Try again in a moment.';
      }

      // How a tour is made, only where it is made: a Live tab, which a new person and a fresh install do not have (lap 6's T3).
      return this.admin && CHANNEL === 'live' ? 'Current Live changes, in the Workbench menu, asks the Live workspace\'s agent for a tour of the Live build. When that build is released, its tour becomes this one, for everyone.' : 'The tour of what each new version changed shows here once it is made.';
    },
  },

  async mounted() {
    try {
      const all = await listTours();

      this.all = Array.isArray(all) ? all : [];
    } catch (e) {
      this.failed = true;
      this.all = [];
    }
  },

  methods: {
    plays(t) {
      return tourPlaysIn(t, CHANNEL);
    },

    where(t) {
      return t.channel === 'live' ? 'Plays in a Live tab' : 'Plays in a tab that is not Live';
    },

    kind() {
      return 'This version';
    },

    meta(t) {
      const steps = `${ t.steps } step${ t.steps === 1 ? '' : 's' }`;
      const at = t.saved?.at ? new Date(t.saved.at) : null;
      const saved = at && !Number.isNaN(at.getTime()) ? `saved ${ at.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) }` : '';

      return [steps, saved, t.about?.from && t.about?.to ? `${ t.about.from } to ${ t.about.to }` : ''].filter(Boolean).join(' · ');
    },

    async play(t) {
      this.opening = t.id;
      this.problem = { ...this.problem, [t.id]: '' };
      try {
        const raw = await fetchTour(t.id);
        const problem = tourProblem(raw);

        if (problem) {
          this.problem = { ...this.problem, [t.id]: problem };

          return;
        }
        this.$emit('close');
        await playTour(raw);
      } catch (e) {
        this.problem = { ...this.problem, [t.id]: `This tour could not be read just now: ${ e?.message || e }` };
      } finally {
        this.opening = '';
      }
    },
  },
};
</script>

<template>
  <UiModal
    title="What's new"
    testid="tours-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <UiText tone="secondary">
        What changed in the Workbench, shown on the real page: a spotlight on one thing at a time and a card that says
        what it is. A tour only shows: nothing is saved while one plays.
      </UiText>
      <UiLoading v-if="tours === null" />
      <UiEmptyState
        v-else-if="!tours.length"
        icon="icon-star"
        :title="emptyTitle"
        :description="emptyText"
      />
      <Stack
        v-else
        gap="3"
      >
        <Box
          v-for="t in tours"
          :key="t.id"
          bordered
          radius="card"
          pad="4"
          :data-testid="`tours-row-${ t.id }`"
        >
          <Stack gap="2">
            <Row
              gap="3"
              align="start"
            >
              <Stack gap="1">
                <Row
                  gap="2"
                  align="center"
                  wrap
                >
                  <UiText weight="semibold">
                    {{ t.title }}
                  </UiText>
                  <UiBadge size="sm">
                    {{ kind() }}
                  </UiBadge>
                  <UiBadge
                    v-if="t.id === unplayed"
                    size="sm"
                    tone="accent"
                    :data-testid="`tours-new-${ t.id }`"
                  >
                    New
                  </UiBadge>
                </Row>
                <UiText
                  v-if="t.summary"
                  size="sm"
                >
                  {{ t.summary }}
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ meta(t) }}
                </UiText>
              </Stack>
              <Spacer />
              <UiButton
                v-if="plays(t)"
                variant="primary"
                size="small"
                :busy="opening === t.id"
                :data-testid="`tours-play-${ t.id }`"
                @click="play(t)"
              >
                Play
              </UiButton>
              <UiText
                v-else
                size="sm"
                tone="muted"
              >
                {{ where(t) }}
              </UiText>
            </Row>
            <UiText
              v-if="problem[t.id]"
              size="sm"
              tone="attention"
              role="alert"
            >
              {{ problem[t.id] }}
            </UiText>
          </Stack>
        </Box>
      </Stack>
    </Stack>
  </UiModal>
</template>
