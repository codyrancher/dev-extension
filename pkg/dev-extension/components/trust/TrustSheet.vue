<script>
// Why you can trust it: how a fix and a review are made here, for someone who has never used it (trust-story.mjs
// tells it; this draws it). One sheet, two tabs, each the same shape: the claim and the numbers behind it, what you
// get with every one (each tile goes to the step that makes it), the steps on one rail (the Workbench's stages and
// your own steps as marks, the skills your agent follows as numbers, each with what it leaves and where it stops),
// why it holds up, and what it has done on rancher/dashboard.
//
// The skills are read from the repository in use when the sheet opens (GET /skills), so each step's skill is a link
// to its own text and "In the skill's words" is the skill's own description, not ours. A skill the repository lacks
// is said to be missing at its step, and above the rail.
//
// Opened from My Work's header and from a fix or review workspace's stage row; from a workspace it opens on that
// workspace's flow, at its stage, with that step marked.
import {
  Stack, Row, Grid, Box, UiModal, UiTabBar, UiHero, UiStat, UiFeature, UiTimeline, UiTimelineStep, UiText, UiHeading, UiLink, UiIcon, UiDisclosure, UiQuote, UiButton, UiBadge
} from '../../ui';
import {
  TRUST_FLOWS, TRUST_PRINCIPLES, trustFlow, trustStepForStage, trustNumbers, trustSkillsKnown, trustSkillsMissing
} from '../../trust-story.mjs';
import { listSkills } from '../../skills';
import { DEV_PRODUCT, BLANK_CLUSTER, SKILLS_ROUTE } from '../../config/constants';

/** A step's place in the page, for the tiles and a workspace's stage to go to. */
function domId(id) {
  return `trust-step-${ id }`;
}

export default {
  name: 'TrustSheet',

  components: {
    Stack, Row, Grid, Box, UiModal, UiTabBar, UiHero, UiStat, UiFeature, UiTimeline, UiTimelineStep, UiText, UiHeading, UiLink, UiIcon, UiDisclosure, UiQuote, UiButton, UiBadge
  },

  props: {
    /** Which story it opens on: `fix` or `review`. */
    flow: {
      type:    String,
      default: 'fix',
    },
    /** A workspace's stage (stage-derive's key): the sheet opens at its step and marks it. */
    stage: {
      type:    String,
      default: '',
    },
  },

  emits: ['close'],

  data() {
    return {
      shown:   trustFlow(this.flow).id,
      /** GET /skills' answer, null until it is read; `failed` when it could not be. */
      answer:  null,
      failed:  false,
      /** The steps whose "How exactly" is open, by id. */
      opened:  {},
    };
  },

  computed: {
    story() {
      return trustFlow(this.shown);
    },

    tabs() {
      return TRUST_FLOWS.map((f) => ({ id: f.id, label: f.label }));
    },

    numbers() {
      return trustNumbers(this.shown);
    },

    known() {
      return trustSkillsKnown(this.shown, this.answer);
    },

    missing() {
      return trustSkillsMissing(this.shown, this.answer);
    },

    /** The step a workspace is at: only on the flow it opened on. */
    currentId() {
      return this.stage && this.shown === trustFlow(this.flow).id ? trustStepForStage(this.shown, this.stage) : '';
    },

    principles() {
      return TRUST_PRINCIPLES;
    },

    lastIndex() {
      return this.story.journey.length - 1;
    },

    repo() {
      return this.answer?.repo || '';
    },

    /** Where the steps come from, in a sentence, and what is missing from it. */
    sourceLine() {
      if (this.failed) {
        return 'The skills could not be read just now, so each step shows what it follows without the skill\'s own words.';
      }
      if (!this.answer) {
        return 'Reading the skills your agents follow…';
      }
      const from = this.repo ? `Read from ${ this.repo }: the skills your agents follow.` : 'Read from the skills your agents follow.';

      if (!this.missing.length) {
        return `${ from } Each step names the skill it follows, and opens it.`;
      }

      return `${ from } ${ this.missing.length } of them ${ this.missing.length === 1 ? 'is' : 'are' } not there, so ${ this.missing.length === 1 ? 'its step does' : 'their steps do' } not run as told here: ${ this.missing.join(', ') }.`;
    },

    skillsPage() {
      return { name: SKILLS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

    proof() {
      return this.story.proof;
    },
  },

  watch: {
    shown() {
      this.opened = {};
    },
  },

  async mounted() {
    if (this.currentId) {
      this.$nextTick(() => this.go(this.currentId, false));
    }
    try {
      this.answer = await listSkills();
    } catch (e) {
      this.failed = true;
    }
  },

  methods: {
    domId,

    /** The Skills page, open on one skill. */
    skillTo(name) {
      return { ...this.skillsPage, query: { skill: name } };
    },

    /** Bring a step into view, and open its "How exactly" when a tile sent the reader there. */
    go(id, open = true) {
      if (open) {
        this.opened = { ...this.opened, [id]: true };
      }
      this.$nextTick(() => {
        const el = document.getElementById(domId(id));

        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },

    toggle(id, open) {
      this.opened = { ...this.opened, [id]: open };
    },

    /** The first of a step's skills the repository describes, for "In the skill's words". */
    words(step) {
      const name = (step.skills || []).find((n) => this.known[n]?.description);

      return name ? { name, text: this.known[name].description } : null;
    },

    stepVariant(j) {
      return j.kind === 'step' ? 'step' : j.kind;
    },
  },
};
</script>

<template>
  <UiModal
    title="Why you can trust it"
    size="wide"
    testid="trust-sheet"
    @close="$emit('close')"
  >
    <Stack gap="6">
      <UiTabBar
        v-model="shown"
        :tabs="tabs"
        aria-label="Which story"
        id-prefix="trust-tab"
        size="sm"
        data-testid="trust-tabs"
      />

      <Stack
        :id="`trust-tab-${ shown }`"
        gap="6"
        role="tabpanel"
        data-testid="trust-panel"
      >
        <UiHero
          :eyebrow="story.hero.eyebrow"
          :title="story.hero.title"
          :lede="story.hero.lede"
          data-testid="trust-hero"
        >
          <Grid
            min-col-width="150px"
            :max-cols="4"
            gap="5"
          >
            <UiStat
              v-for="s in story.hero.stats"
              :key="s.label"
              :value="s.value"
              :label="s.label"
              :detail="s.detail"
            />
          </Grid>
        </UiHero>

        <Stack
          gap="4"
          data-testid="trust-evidence"
        >
          <Stack gap="1">
            <UiHeading :level="3">
              {{ story.evidenceTitle }}
            </UiHeading>
            <UiText
              size="sm"
              tone="muted"
            >
              Each one is made by a step below. Choose one to see how.
            </UiText>
          </Stack>
          <Grid
            min-col-width="240px"
            :max-cols="3"
            gap="4"
          >
            <UiFeature
              v-for="e in story.evidence"
              :key="e.id"
              :icon="e.icon"
              :hue="e.hue"
              :title="e.title"
              interactive
              :data-testid="`trust-evidence-${ e.id }`"
              @select="go(e.step)"
            >
              {{ e.text }}
            </UiFeature>
          </Grid>
        </Stack>

        <Stack
          gap="4"
          data-testid="trust-journey"
        >
          <Stack gap="2">
            <UiHeading :level="3">
              {{ story.journeyTitle }}
            </UiHeading>
            <Row
              gap="5"
              row-gap="2"
              wrap
              align="center"
            >
              <Row
                gap="2"
                align="center"
              >
                <UiIcon
                  name="icon-quick-action"
                  tone="accent"
                  size="sm"
                />
                <UiText size="sm">
                  The Workbench
                </UiText>
              </Row>
              <Row
                gap="2"
                align="center"
              >
                <UiBadge
                  tone="accent"
                  size="sm"
                >
                  1
                </UiBadge>
                <UiText size="sm">
                  A skill your agent follows
                </UiText>
              </Row>
              <Row
                gap="2"
                align="center"
              >
                <UiIcon
                  name="icon-user"
                  hue="green"
                  size="sm"
                />
                <UiText size="sm">
                  Yours to do
                </UiText>
              </Row>
            </Row>
            <UiText
              size="sm"
              :tone="missing.length ? 'attention' : 'muted'"
              data-testid="trust-source"
            >
              {{ sourceLine }}
            </UiText>
          </Stack>

          <UiTimeline :aria-label="story.label">
            <UiTimelineStep
              v-for="(j, i) in story.journey"
              :id="domId(j.id)"
              :key="j.id"
              :variant="stepVariant(j)"
              :marker="numbers[j.id] || ''"
              :icon="j.kind === 'step' ? '' : j.icon"
              :meta="j.meta || ''"
              :title="j.title"
              :current="j.id === currentId"
              :last="i === lastIndex"
              :data-testid="`trust-step-${ j.id }`"
            >
              <UiText as="p">
                {{ j.text }}
              </UiText>

              <template v-if="j.kind === 'step'">
                <Row
                  gap="3"
                  row-gap="2"
                  wrap
                  align="center"
                  data-testid="trust-step-skills"
                >
                  <UiText
                    size="xs"
                    tone="muted"
                    uppercase
                    weight="semibold"
                  >
                    {{ j.skills.length === 1 ? 'Skill' : 'Skills' }}
                  </UiText>
                  <template
                    v-for="name in j.skills"
                    :key="name"
                  >
                    <UiLink
                      v-if="known[name].present"
                      :to="skillTo(name)"
                      :title="known[name].description || `Open ${ name } in Skills`"
                    >
                      <UiText
                        size="sm"
                        mono
                      >
                        {{ name }}
                      </UiText>
                    </UiLink>
                    <UiBadge
                      v-else
                      tone="attention"
                      size="sm"
                      :title="`${ name } is not in ${ repo || 'the skills repository' }`"
                    >
                      {{ name }} · missing
                    </UiBadge>
                  </template>
                </Row>

                <Stack
                  gap="2"
                  data-testid="trust-step-evidence"
                >
                  <Row
                    v-for="ev in j.evidence"
                    :key="ev.label"
                    gap="3"
                    align="center"
                  >
                    <UiIcon
                      :name="ev.icon"
                      tone="accent"
                      size="sm"
                    />
                    <UiText size="sm">
                      {{ ev.label }}
                      <UiText
                        v-if="ev.where"
                        size="sm"
                        tone="muted"
                      >
                        · {{ ev.where }}
                      </UiText>
                    </UiText>
                  </Row>
                </Stack>

                <Box
                  tone="accent"
                  bordered
                  radius="ctl"
                  pad="4"
                  data-testid="trust-step-gate"
                >
                  <Row
                    gap="3"
                    align="start"
                  >
                    <UiIcon
                      name="icon-lock"
                      tone="accent"
                      size="sm"
                    />
                    <UiText
                      size="sm"
                      weight="medium"
                    >
                      {{ j.gate }}
                    </UiText>
                  </Row>
                </Box>

                <UiDisclosure
                  flush
                  :open="!!opened[j.id]"
                  data-testid="trust-step-how"
                  @update:open="toggle(j.id, $event)"
                >
                  <template #summary>
                    <UiText
                      size="sm"
                      weight="semibold"
                    >
                      How exactly
                    </UiText>
                  </template>
                  <Stack
                    gap="3"
                    data-testid="trust-step-how-body"
                  >
                    <Row
                      v-for="line in j.how"
                      :key="line"
                      gap="3"
                      align="start"
                    >
                      <UiIcon
                        name="icon-checkmark"
                        tone="done"
                        size="xs"
                      />
                      <UiText size="sm">
                        {{ line }}
                      </UiText>
                    </Row>
                    <UiQuote
                      v-if="words(j)"
                      :cite="`In the skill's own words · ${ words(j).name }`"
                      :lines="0"
                      data-testid="trust-step-words"
                    >
                      {{ words(j).text }}
                    </UiQuote>
                  </Stack>
                </UiDisclosure>
              </template>
            </UiTimelineStep>
          </UiTimeline>
        </Stack>

        <Stack
          gap="4"
          data-testid="trust-principles"
        >
          <UiHeading :level="3">
            Why it holds up
          </UiHeading>
          <Grid
            min-col-width="240px"
            :max-cols="3"
            gap="4"
          >
            <UiFeature
              v-for="p in principles"
              :key="p.title"
              :icon="p.icon"
              :hue="p.hue"
              :title="p.title"
            >
              {{ p.text }}
            </UiFeature>
          </Grid>
        </Stack>

        <Stack
          v-if="proof"
          gap="4"
          data-testid="trust-proof"
        >
          <UiHeading :level="3">
            {{ proof.title }}
          </UiHeading>
          <Box
            bordered
            radius="card"
            pad="5"
            tone="raised"
          >
            <Stack gap="4">
              <Stack gap="2">
                <Row
                  gap="3"
                  align="center"
                  wrap
                >
                  <UiBadge
                    tone="done"
                    size="sm"
                  >
                    {{ proof.example.state }}
                  </UiBadge>
                  <UiLink
                    :href="`https://github.com/${ proof.example.repo }/pull/${ proof.example.number }`"
                    external
                  >
                    #{{ proof.example.number }} {{ proof.example.title }}
                  </UiLink>
                </Row>
                <UiText
                  size="sm"
                  tone="secondary"
                >
                  The cause, in one sentence: {{ proof.example.cause }}
                </UiText>
              </Stack>
              <Grid
                min-col-width="150px"
                :max-cols="3"
                gap="5"
              >
                <UiStat
                  v-for="f in proof.example.facts"
                  :key="f.label"
                  :value="f.value"
                  :label="f.label"
                  :detail="f.detail || ''"
                  tone="default"
                />
              </Grid>
            </Stack>
          </Box>
          <Stack gap="3">
            <UiText size="sm">
              Since {{ proof.record.since }}, rancher/dashboard pull requests with this flow's Before and After videos:
            </UiText>
            <Grid
              min-col-width="150px"
              :max-cols="4"
              gap="5"
            >
              <UiStat
                v-for="s in proof.record.stats"
                :key="s.label"
                :value="s.value"
                :label="s.label"
                :detail="s.detail"
              />
            </Grid>
            <Row
              gap="3"
              align="center"
              wrap
            >
              <UiLink
                :href="proof.record.search"
                external
              >
                See them on GitHub
              </UiLink>
              <UiText
                size="xs"
                tone="muted"
              >
                Counted on {{ proof.record.asOf }}
              </UiText>
            </Row>
          </Stack>
        </Stack>
      </Stack>
    </Stack>

    <template #footer>
      <Row
        justify="between"
        align="center"
        gap="4"
        wrap
        fill
      >
        <UiText
          size="sm"
          tone="muted"
        >
          Every step names the skill it follows.
          <UiLink :to="skillsPage">
            Read the skills
          </UiLink>
        </UiText>
        <UiButton
          variant="primary"
          data-testid="trust-close"
          @click="$emit('close')"
        >
          Close
        </UiButton>
      </Row>
    </template>
  </UiModal>
</template>
