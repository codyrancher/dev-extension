<script>
// The guided-tour player's face (tour-play.ts plays the tour): the spotlight over the page and the card that says
// what it points at, with Back, Next and End tour. The first step tells the story, "Where we come from" and "What we
// did", with the credits under it. While a step sets up, Next is off and the card says it is looking; a step that
// could not set up the page says in words what is not there, and a write the tour stopped is said too; the tour goes
// on. Focus goes to the card's title as each step shows, so a keyboard follows the tour.
import {
  Stack, Row, Grid, Spacer, UiSpotlight, UiCoachCard, UiProse, UiButton, UiText
} from '../../ui';
import { tourText } from '../../tour-format.mjs';

export default {
  name: 'TourPlayer',

  components: {
    Stack, Row, Grid, Spacer, UiSpotlight, UiCoachCard, UiProse, UiButton, UiText,
  },

  props: {
    /** `{ state, next, back, stop, setCardMeasure }` from tour-play.ts; `stop` ends the tour as a person does. */
    player: {
      type:     Object,
      required: true,
    },
  },

  computed: {
    state() {
      return this.player.state;
    },

    tour() {
      return this.state.tour;
    },

    step() {
      return this.tour?.steps?.[this.state.index] || null;
    },

    count() {
      return this.tour?.steps?.length || 0;
    },

    last() {
      return this.state.index >= this.count - 1;
    },

    /** Who made what the tour shows, under its story: Development and Design, each a list of names. */
    credits() {
      const c = this.tour?.credits || {};

      return [['Development', c.dev], ['Design', c.design]].filter(([, names]) => names?.length).map(([label, names]) => ({ label, names: names.join(', ') }));
    },
  },

  watch: {
    'state.ready'(ready) {
      if (ready) {
        this.$nextTick(() => this.$refs.card?.focusTitle());
      }
    },
  },

  mounted() {
    this.player.setCardMeasure(() => this.$refs.card?.size() || { width: 400, height: 0 });
  },

  methods: {
    text: tourText,
  },
};
</script>

<template>
  <template v-if="tour && step && !state.ending">
    <UiSpotlight :boxes="state.boxes" />
    <UiCoachCard
      ref="card"
      :title="step.title"
      :eyebrow="tour.title"
      :meta="`${ state.index + 1 } of ${ count }`"
      :top="state.card.top"
      :left="state.card.left"
      :width="state.card.width"
    >
      <Stack gap="3">
        <Grid
          v-if="step.story"
          min-col-width="240px"
          :max-cols="2"
          gap="5"
        >
          <Stack gap="2">
            <UiText
              size="sm"
              weight="semibold"
              tone="accent"
            >
              Where we come from
            </UiText>
            <UiProse :blocks="text(step.story.from)" />
          </Stack>
          <Stack gap="2">
            <UiText
              size="sm"
              weight="semibold"
              tone="accent"
            >
              What we did
            </UiText>
            <UiProse :blocks="text(step.story.did)" />
          </Stack>
        </Grid>
        <UiProse
          v-if="step.body"
          :blocks="text(step.body)"
        />
        <Row
          v-if="step.story && credits.length"
          gap="5"
          wrap
        >
          <UiText
            v-for="c in credits"
            :key="c.label"
            size="sm"
          >
            <UiText
              size="sm"
              tone="secondary"
            >
              {{ c.label }}
            </UiText>
            {{ c.names }}
          </UiText>
        </Row>
        <UiText
          v-if="state.looking && !state.ready"
          size="sm"
          tone="secondary"
          role="status"
          data-testid="tour-looking"
        >
          Looking for what this step shows on the page…
        </UiText>
        <UiText
          v-if="state.error"
          size="sm"
          tone="attention"
          data-testid="tour-error"
        >
          {{ state.error }}
        </UiText>
        <UiText
          v-if="state.blocked.length"
          size="sm"
          tone="attention"
          data-testid="tour-blocked"
        >
          This step tried to save something, and the tour stopped it: nothing was sent.
        </UiText>
      </Stack>
      <template
        v-if="step.info"
        #info
      >
        <UiProse
          size="sm"
          :blocks="text(step.info)"
        />
      </template>
      <template #actions>
        <UiButton
          variant="link"
          data-testid="tour-end"
          @click="player.stop()"
        >
          End tour
        </UiButton>
        <Spacer />
        <UiButton
          variant="secondary"
          :disabled="state.index === 0"
          data-testid="tour-back"
          @click="player.back()"
        >
          Back
        </UiButton>
        <UiButton
          variant="primary"
          :disabled="!state.ready"
          data-testid="tour-next"
          @click="player.next()"
        >
          {{ last ? 'Finish' : 'Next' }}
        </UiButton>
      </template>
    </UiCoachCard>
  </template>
</template>
