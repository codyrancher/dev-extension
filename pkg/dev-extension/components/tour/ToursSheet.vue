<script>
// The Rancher's guided tours (GET /tours; tour-play.ts plays one): each with what it is about, how many steps, when it
// was saved, and Play. A tour about the Live build plays in a Live tab only, one about the installed version in a tab
// that is not Live; the other kind says where it plays instead of offering Play. Playing one closes the sheet first,
// so the tour has the page.
import {
  Stack, Row, Box, Spacer, UiModal, UiText, UiButton, UiBadge, UiEmptyState, UiLoading
} from '../../ui';
import { CHANNEL } from '../../channel';
import { tourPlaysIn } from '../../tour-format.mjs';
import {
  listTours, fetchTour, tourProblem, playTour
} from '../../tour-play';

export default {
  name: 'ToursSheet',

  components: {
    Stack, Row, Box, Spacer, UiModal, UiText, UiButton, UiBadge, UiEmptyState, UiLoading,
  },

  emits: ['close'],

  data() {
    return {
      tours: null, failed: false, opening: '', problem: {},
    };
  },

  async mounted() {
    try {
      this.tours = await listTours();
    } catch (e) {
      this.failed = true;
      this.tours = [];
    }
  },

  methods: {
    plays(t) {
      return tourPlaysIn(t, CHANNEL);
    },

    where(t) {
      return t.channel === 'live' ? 'Plays in a Live tab' : 'Plays in a tab that is not Live';
    },

    kind(t) {
      return { live: 'Live', stable: 'Installed version' }[t.channel] || '';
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
    title="Guided tours"
    testid="tours-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <UiText tone="secondary">
        Tours of this Rancher, each over the real page: a spotlight on one thing at a time and a card that says what it
        is. A tour only shows: nothing is saved while one plays.
      </UiText>
      <UiLoading v-if="tours === null" />
      <UiEmptyState
        v-else-if="!tours.length"
        icon="icon-compass"
        :title="failed ? 'The tours could not be read just now' : 'No tours yet'"
        :description="failed ? 'Try again in a moment.' : 'An agent makes one with the my-guided-tour skill, and it shows here.'"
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
                  <UiBadge
                    v-if="kind(t)"
                    size="sm"
                    :tone="t.channel === 'live' ? 'accent' : 'default'"
                  >
                    {{ kind(t) }}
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
