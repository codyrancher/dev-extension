<script>
// How it works, and why you can trust it: how a fix and a review are made here, for someone who has never used it
// (trust-story.mjs tells it; this draws it). One sheet, two tabs, each the same shape and in the order a sceptic
// asks: the claim and its numbers, a real one start to finish, what you get with every one (each tile goes to the
// step that makes it), then every step on one rail, grouped by the workspace page's own stages, numbered as its
// stepper numbers them. Under each stage, what your agent does there (each step names the skill it follows, its
// rule, and How exactly) and what is yours to do.
//
// The skills are read from the repository in use when the sheet opens (GET /skills): each step links its skill's
// text, How exactly quotes what the agent is told, and a skill the repository lacks is said to be missing.
//
// Opened from My Work's header and from a fix or review workspace's title row, both called How it works. From a
// workspace it opens on that workspace's flow, at the top, with a line saying which stage the workspace is at and
// a button to it; that stage is marked You are here.
import {
  Stack, Row, Grid, Box, UiModal, UiTabBar, UiHero, UiStat, UiStatGroup, UiFeature, UiTimeline, UiTimelineStep, UiTimelineKey, UiText, UiHeading, UiLink, UiIcon, UiDisclosure, UiQuote, UiButton, UiBadge
} from '../../ui';
import {
  TRUST_FLOWS, TRUST_KEY, trustFlow, trustStepForStage, trustStageOf, trustSkillsKnown, trustSkillsMissing
} from '../../trust-story.mjs';
import { listSkills } from '../../skills';
import { NarrowMixin } from '../../design/narrow';
import { DEV_PRODUCT, BLANK_CLUSTER, SKILLS_ROUTE } from '../../config/constants';

/** A step's place in the page, for the tiles and the workspace line to go to. */
function domId(id) {
  return `trust-step-${ id }`;
}

/** How many of a step's skills are named in its Follows line; the rest are in How exactly. */
const FOLLOWS_SHOWN = 2;

export default {
  name: 'TrustSheet',

  components: {
    Stack, Row, Grid, Box, UiModal, UiTabBar, UiHero, UiStat, UiStatGroup, UiFeature, UiTimeline, UiTimelineStep, UiTimelineKey, UiText, UiHeading, UiLink, UiIcon, UiDisclosure, UiQuote, UiButton, UiBadge
  },

  props: {
    /** Which story it opens on: `fix` or `review`. */
    flow: {
      type:    String,
      default: 'fix',
    },
    /** A workspace's stage (stage-derive's key): the sheet says so at its top and marks that stage. */
    stage: {
      type:    String,
      default: '',
    },
    /** The footer's button, which closes the sheet: where it goes back to. */
    backLabel: {
      type:    String,
      default: 'Close',
    },
  },

  mixins: [NarrowMixin],

  emits: ['close'],

  data() {
    return {
      shown:  trustFlow(this.flow).id,
      /** GET /skills' answer, null until it is read; `failed` when it could not be. */
      answer: null,
      failed: false,
      /** The steps whose How exactly is open, by id. */
      opened: {},
    };
  },

  computed: {
    story() {
      return trustFlow(this.shown);
    },

    tabs() {
      return TRUST_FLOWS.map((f) => ({ id: f.id, label: f.label }));
    },

    key() {
      return TRUST_KEY;
    },

    known() {
      return trustSkillsKnown(this.shown, this.answer);
    },

    missing() {
      return trustSkillsMissing(this.shown, this.answer);
    },

    /** The stage row a workspace is at: only on the flow it opened on. */
    currentId() {
      return this.stage && this.shown === trustFlow(this.flow).id ? trustStepForStage(this.shown, this.stage) : '';
    },

    current() {
      return this.story.journey.find((j) => j.id === this.currentId) || null;
    },

    lastIndex() {
      return this.story.journey.length - 1;
    },

    repo() {
      return this.answer?.repo || '';
    },

    /** What a skill is, in one sentence, and what the repository in use lacks. */
    skillsLine() {
      const where = this.repo ? ` in ${ this.repo }` : '';
      const line = `Your agent does not improvise. Every step it takes follows a written skill, a file${ where } you can open and read.`;

      if (this.failed) {
        return `${ line } The skills could not be read just now, so the steps below show no skill's own words.`;
      }
      if (!this.missing.length) {
        return line;
      }

      return `${ line } ${ this.missing.length === 1 ? 'One of them is' : `${ this.missing.length } of them are` } not there, so ${ this.missing.length === 1 ? 'its step does' : 'their steps do' } not run as told here: ${ this.missing.join(', ') }.`;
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

    /** Bring a step into view and put focus on its heading; open its How exactly when a tile sent the reader. */
    go(id, open = true) {
      if (open) {
        this.opened = { ...this.opened, [id]: true };
      }
      this.$nextTick(() => {
        const el = document.getElementById(domId(id));

        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el?.querySelector('h1, h2, h3, h4, h5, h6')?.focus({ preventScroll: true });
      });
    },

    toggle(id, open) {
      this.opened = { ...this.opened, [id]: open };
    },

    /** The skills named in a step's Follows line. */
    follows(step) {
      return (step.skills || []).slice(0, FOLLOWS_SHOWN);
    },

    /** How many more skills a step follows than its Follows line names. */
    more(step) {
      return Math.max(0, (step.skills || []).length - FOLLOWS_SHOWN);
    },

    /** Each of a step's skills the repository describes, with what the agent is told. */
    told(step) {
      return (step.skills || []).filter((n) => this.known[n]?.description).map((n) => ({ name: n, text: this.known[n].description }));
    },

    /** Where a tile's point is made: the step, and the stage it is at. */
    tileWhere(e) {
      const step = this.story.journey.find((j) => j.id === e.step);
      const at = trustStageOf(this.shown, e.step);

      return step ? `${ at ? `${ at.title } · ` : '' }${ step.title }` : '';
    },

    kindLabel(j) {
      return { milestone: j.meta, person: 'Yours to do', step: 'Your agent' }[j.kind] || '';
    },

    exampleUrl(example) {
      return `https://github.com/${ example.repo }/pull/${ example.number }`;
    },
  },
};
</script>

<template>
  <UiModal
    title="How it works"
    width="lg"
    testid="trust-sheet"
    @close="$emit('close')"
  >
    <Stack gap="6">
      <UiTabBar
        v-model="shown"
        :tabs="tabs"
        aria-label="Which story"
        id-prefix="trust"
        size="sm"
        data-testid="trust-tabs"
      />

      <Stack
        :id="`trust-${ shown }`"
        gap="6"
        role="tabpanel"
        :aria-labelledby="`trust-tab-${ shown }`"
        data-testid="trust-panel"
      >
        <Box
          v-if="current"
          tone="accent"
          bordered
          radius="ctl"
          pad="4"
          data-testid="trust-here"
        >
          <Row
            gap="4"
            align="center"
            justify="between"
            wrap
          >
            <UiText size="sm">
              This workspace is at <UiText
                size="sm"
                weight="semibold"
              >
                {{ current.title }}
              </UiText>, {{ current.meta.toLowerCase() }}.
            </UiText>
            <UiButton
              variant="secondary"
              size="small"
              data-testid="trust-here-go"
              @click="go(current.id, false)"
            >
              Show me that stage
            </UiButton>
          </Row>
        </Box>

        <UiHero
          :eyebrow="story.hero.eyebrow"
          :title="story.hero.title"
          :lede="story.hero.lede"
          data-testid="trust-hero"
        >
          <UiStatGroup :max="4">
            <UiStat
              v-for="s in story.hero.stats"
              :key="s.label"
              :value="s.value"
              :label="s.label"
              :detail="s.detail"
            />
          </UiStatGroup>
        </UiHero>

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
                  <UiText weight="semibold">
                    #{{ proof.example.number }} {{ proof.example.title }}
                  </UiText>
                </Row>
                <UiText
                  v-if="proof.example.cause"
                  size="sm"
                  tone="secondary"
                >
                  {{ proof.example.causeLabel }} {{ proof.example.cause }}
                </UiText>
              </Stack>
              <UiStatGroup
                :max="3"
                :phone-cols="3"
              >
                <UiStat
                  v-for="f in proof.example.facts"
                  :key="f.label"
                  :value="f.value"
                  :label="f.label"
                  :detail="f.detail || ''"
                  tone="default"
                />
              </UiStatGroup>
              <UiLink
                :href="exampleUrl(proof.example)"
                external
              >
                {{ proof.example.watch }}
              </UiLink>
            </Stack>
          </Box>
          <Stack gap="3">
            <UiText size="sm">
              {{ proof.record.intro }}
            </UiText>
            <UiStatGroup
              :max="3"
              :phone-cols="3"
            >
              <UiStat
                v-for="s in proof.record.stats"
                :key="s.label"
                :value="s.value"
                :label="s.label"
                :detail="s.detail"
              />
            </UiStatGroup>
            <Row
              gap="3"
              align="center"
              wrap
            >
              <UiLink
                v-if="proof.record.search"
                :href="proof.record.search"
                external
              >
                {{ proof.record.link }}
              </UiLink>
              <template v-if="proof.record.prs">
                <UiText size="sm">
                  The reviews:
                </UiText>
                <UiLink
                  v-for="n in proof.record.prs"
                  :key="n"
                  :href="exampleUrl({ repo: proof.example.repo, number: n })"
                  external
                >
                  #{{ n }}
                </UiLink>
              </template>
              <UiText
                size="xs"
                tone="muted"
              >
                {{ proof.record.asOf }}
              </UiText>
            </Row>
          </Stack>
        </Stack>

        <Stack
          gap="4"
          data-testid="trust-evidence"
        >
          <UiHeading :level="3">
            {{ story.evidenceTitle }}
          </UiHeading>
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
              <template #meta>
                <UiText
                  size="xs"
                  tone="accent"
                  weight="medium"
                >
                  <UiText sr-only>
                    Leads to
                  </UiText>
                  <!-- One line, with no space before the arrow: a no-break space keeps it with the last word. -->
                  {{ tileWhere(e) }}<UiText aria-hidden="true">&nbsp;→</UiText>
                </UiText>
              </template>
            </UiFeature>
          </Grid>
        </Stack>

        <Stack
          gap="4"
          data-testid="trust-journey"
        >
          <Stack gap="3">
            <UiHeading :level="3">
              {{ story.journeyTitle }}
            </UiHeading>
            <UiText
              :tone="missing.length ? 'attention' : 'secondary'"
              data-testid="trust-skills-line"
            >
              {{ skillsLine }}
            </UiText>
            <UiTimelineKey
              :items="key"
              aria-label="What the marks mean"
            />
          </Stack>

          <UiTimeline :aria-label="story.label">
            <UiTimelineStep
              v-for="(j, i) in story.journey"
              :id="domId(j.id)"
              :key="j.id"
              :variant="j.kind"
              :marker="j.marker || ''"
              :icon="j.kind === 'milestone' ? '' : j.icon"
              :meta="j.kind === 'step' ? '' : j.meta"
              :title="j.title"
              :kind-label="kindLabel(j)"
              :current="j.id === currentId"
              current-label="You are here"
              :last="i === lastIndex"
              :data-testid="`trust-step-${ j.id }`"
            >
              <UiText as="p">
                {{ j.text }}
              </UiText>

              <template v-if="j.kind === 'step'">
                <Row
                  gap="3"
                  row-gap="1"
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
                    Follows
                  </UiText>
                  <template
                    v-for="name in follows(j)"
                    :key="name"
                  >
                    <UiLink
                      v-if="known[name].present"
                      :to="skillTo(name)"
                      :title="`Open the ${ name } skill`"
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
                  <UiText
                    v-if="more(j)"
                    size="sm"
                    tone="muted"
                  >
                    and {{ more(j) }} more
                  </UiText>
                </Row>

                <Row
                  gap="3"
                  align="start"
                  data-testid="trust-step-rule"
                >
                  <UiBadge
                    tone="accent"
                    size="sm"
                  >
                    Rule
                  </UiBadge>
                  <UiText
                    size="sm"
                    weight="medium"
                  >
                    {{ j.rule }}
                  </UiText>
                </Row>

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
                    <UiText sr-only>
                      : {{ j.title }}
                    </UiText>
                  </template>
                  <Stack
                    gap="4"
                    data-testid="trust-step-how-body"
                  >
                    <Stack gap="2">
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
                    </Stack>
                    <Stack gap="2">
                      <UiText
                        size="xs"
                        tone="muted"
                        uppercase
                        weight="semibold"
                      >
                        What it leaves you
                      </UiText>
                      <Row
                        v-for="ev in j.evidence"
                        :key="ev.label"
                        gap="3"
                        align="start"
                      >
                        <UiIcon
                          :name="ev.icon"
                          tone="accent"
                          size="sm"
                        />
                        <UiText size="sm">
                          {{ ev.label }}
                          <UiText
                            size="sm"
                            tone="muted"
                          >
                            · {{ ev.where }}
                          </UiText>
                        </UiText>
                      </Row>
                    </Stack>
                    <Stack
                      v-if="told(j).length"
                      gap="2"
                      data-testid="trust-step-told"
                    >
                      <UiText
                        size="xs"
                        tone="muted"
                        uppercase
                        weight="semibold"
                      >
                        What the agent is told
                      </UiText>
                      <UiQuote
                        v-for="t in told(j)"
                        :key="t.name"
                        :cite="t.name"
                        :lines="0"
                      >
                        {{ t.text }}
                      </UiQuote>
                    </Stack>
                  </Stack>
                </UiDisclosure>
              </template>
            </UiTimelineStep>
          </UiTimeline>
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
          <template v-if="!narrow">
            Every skill is a file you can read.
          </template>
          <UiLink :to="skillsPage">
            Open the skills
          </UiLink>
        </UiText>
        <UiButton
          variant="primary"
          data-testid="trust-close"
          @click="$emit('close')"
        >
          {{ backLabel }}
        </UiButton>
      </Row>
    </template>
  </UiModal>
</template>
