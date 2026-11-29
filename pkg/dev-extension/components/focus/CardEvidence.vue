<script setup lang="ts">
/**
 * The things you would have gone and looked up, as one line of facts under the card's lede.
 *
 * How big the change is, what CI says about it, who said yes, what is running on a link, what the
 * agent recorded, how long it has sat, and the description if there is one to read. None of them
 * is the point of a card - the change itself or the agent's review is - so all of them are one
 * 26px line above it, in the order you would ask.
 *
 * **It was a toolbar, and it was a sideways scroller.** Every one of those facts was a bordered
 * box: three `StatPill`s at an 8px radius beside four `.u-pill` capsules at 999px on the same
 * 26px row, in a strip with `overflow: auto` and a 24px fade. What that cost, all measured on the
 * live deck:
 *
 *   - `.card__strip` scrollWidth/clientWidth 593/472, 601/543, 740/524, 596/563 - overflowing on
 *     4 of the 11 cards walked, with a hidden scrollbar and a fade as the only sign of it.
 *   - on the red-pr card, `.ck` - the one control that card exists for, the list of failures -
 *     measured x812 to r1025 against a window of 1024: off the screen.
 *   - on the review-asked card the strip arrived already scrolled (`scrollLeft` 216 with no
 *     interaction), because `.u-fade-x > * { scroll-snap-align: start }` landed on this
 *     component's own `display: contents` root, which measures 0px wide - so the zero-box wrapper
 *     was the snap target and the real pills inside it were not. The first thing on the fact line
 *     was 60px of a pill reading "OVED", with `+13281 added` and `-507 removed` off the card to
 *     the left.
 *   - and when everything on a row has a border, nothing on it reads as a control.
 *
 * So: the numbers are text, coloured, with `·` between them, on one line that ellipsises and
 * never scrolls. A border is kept for the two or three things that are actually pressable, and
 * anything past that collapses into one `+n` chip that opens a popover - the pattern
 * CardChecks already uses. `StatPill` is gone; it was the only box on the row that did not know
 * it was on a row.
 */
import { computed, ref } from 'vue';
import {
  Row, Stack, UiButton, UiChip, UiDot, UiLink, UiText,
} from '../../ui';
import AppIcon from '../icons/AppIcon.vue';
import MediaViewer from '../media/MediaViewer.vue';
import MediaStrip from './MediaStrip.vue';
import DevPopover from '../DevPopover.vue';
import type { CardArtifacts } from '../../focus-artifacts';

const props = defineProps<{
  artifacts: CardArtifacts;
  /**
   * The fact the card's 36px lede has already said, which this row may not say again.
   *
   * `13 files changed` at 36px with `13 FILES` 50px beside it, on 9 of the deck's 26 cards; the
   * same with `157`. The deltas stay - they are the pair nobody reads off the lede - and the
   * count goes, because one of them earns its place and not both. See `claimed` in FocusCard.
   */
  claimed?: string;
  /**
   * The card's body is the diff viewer. The size of the change is left off this row, because the
   * file tree says it file by file, and so is how many checks passed: one that failed is on the
   * card's identifier and one still running is still said.
   */
  diff?: boolean;
  /** How long it has sat, in the card's own words, or '' where the lede already said it. */
  waited?: string;
  /**
   * What the description would be called, where there is one to read and a surface it would eat.
   *
   * The control for it belongs on this line with the other things you go and look at, rather than
   * in a second row of the card's own - which is what made the band wrap to 71px and 105px.
   */
  prose?: string;
  /**
   * How many comments there are, where the card's subject is not the comments.
   *
   * The start-fix card withheld the only evidence its issue had: the screenshot is in a comment,
   * the head printed "2 comments" and nothing opened them. This is the control that does, the way
   * the recordings pill opens the recordings.
   */
  talk?: number;
  /**
   * The pull request this card is about, when it is about one: the line then opens it - the
   * description as it renders, its checklist and a review box - over the card. See PrSheet.
   */
  pr?: number;
  /**
   * The issue this card's work is for, where there is no pull request yet: the line then opens
   * the issue in full - its description as it renders, and its comments - over the card.
   */
  issue?: number;
}>();

const emit = defineEmits<{ (e: 'read'): void; (e: 'talk'): void; (e: 'pr'): void; (e: 'issue'): void }>();

const viewing = ref<{ start?: number } | null>(null);

const pictured = computed(() => {
  const pictures = props.artifacts.media.filter((item) => item.kind !== 'text');

  return pictures.some((item) => item.featured !== undefined) ? pictures.some((item) => item.featured) : pictures.length > 0;
});

/** The overflow, when there are more things to go and look at than fit on a 26px line. */
const moreOpen = ref(false);
const more = ref<HTMLElement | null>(null);

const approved = computed(() => props.artifacts.reviewers?.approved || []);

/** One tone per kind of number, so the colour does the work the borders were doing badly. */
type Tone = '' | 'good' | 'bad' | 'warn';
interface Fact { n: string; of: string; tone: Tone }

const facts = computed<Fact[]>(() => {
  const a = props.artifacts;
  const out: Fact[] = [];

  if (a.stat && !props.diff) {
    if (props.claimed !== 'files') {
      out.push({ n: String(a.stat.files), of: a.stat.files === 1 ? 'file' : 'files', tone: '' });
    }
    out.push({ n: `+${ a.stat.added }`, of: '', tone: 'good' });
    out.push({ n: `−${ a.stat.removed }`, of: '', tone: 'bad' });
  }
  if (a.ci?.pending) {
    out.push({ n: String(a.ci.pending), of: 'still running', tone: 'warn' });
  }
  if (a.ci?.passed && !props.diff) {
    out.push({ n: String(a.ci.passed), of: 'passed', tone: 'good' });
  }
  for (const who of approved.value) {
    out.push({ n: who, of: 'approved', tone: 'good' });
  }
  if (props.waited) {
    out.push({ n: props.waited, of: 'waiting', tone: '' });
  }

  return out;
});

interface Go {
  key: string;
  label: string;
  icon: 'expand' | 'play' | 'pencil' | 'send' | 'document';
  url: string;
  /** For a live build: which of the four states its dot is in. */
  state: string;
  title: string;
}

const goes = computed<Go[]>(() => {
  const a = props.artifacts;
  const out: Go[] = props.pr ? [{
    key: 'pr', label: `PR #${ props.pr }`, icon: 'document', url: '', state: '', title: 'The pull request as it renders, with its checklist and a review box',
  }] : props.issue ? [{
    key: 'issue', label: `Issue #${ props.issue }`, icon: 'document', url: '', state: '', title: 'The issue as it renders, with what was said under it',
  }] : [];

  out.push(...a.live.map((live) => ({
    key:   `live-${ live.kind }`,
    label: live.state === 'serving' ? live.label : `${ live.label } ${ live.state }`,
    icon:  'expand' as const,
    url:   live.url || '',
    state: live.state,
    title: live.detail || live.label,
  })));

  if (props.talk) {
    const label = `${ props.talk } ${ props.talk === 1 ? 'comment' : 'comments' }`;

    out.push({
      key: 'talk', label, icon: 'send', url: '', state: '', title: `Read what was said: ${ label }`,
    });
  }
  if (props.prose) {
    out.push({
      key: 'prose', label: `Read ${ props.prose.toLowerCase() }`, icon: 'pencil', url: '', state: '', title: `Read ${ props.prose.toLowerCase() }`,
    });
  }

  return out;
});

const room = computed(() => (pictured.value ? 2 : 3));
const shown = computed(() => goes.value.slice(0, room.value));
const over = computed(() => goes.value.slice(shown.value.length));

function pressed(go: Go) {
  moreOpen.value = false;
  if (go.key === 'prose') {
    emit('read');
  } else if (go.key === 'talk') {
    emit('talk');
  } else if (go.key === 'pr') {
    emit('pr');
  } else if (go.key === 'issue') {
    emit('issue');
  }
}

const has = computed(() => Boolean(facts.value.length || goes.value.length || props.artifacts.media.length));

function factTone(tone: Tone): 'default' | 'done' | 'error' | 'attention' {
  if (tone === 'good') {
    return 'done';
  }
  if (tone === 'bad') {
    return 'error';
  }

  return tone === 'warn' ? 'attention' : 'default';
}

function liveTone(state: string): 'done' | 'attention' | 'error' | 'muted' {
  if (state === 'serving') {
    return 'done';
  }
  if (state === 'building') {
    return 'attention';
  }

  return state === 'failed' ? 'error' : 'muted';
}
</script>

<template>
  <Row v-if="has" gap="2" align="center" wrap fill>
    <!-- The numbers, as one line of text that loses its tail rather than scrolling. -->
    <Row v-if="facts.length" gap="1" align="center" wrap fill>
      <template v-for="(fact, n) in facts" :key="`${ fact.n }-${ fact.of }`">
        <UiText v-if="n" size="sm" tone="muted">·</UiText>
        <Row gap="1" align="center">
          <UiText size="sm" weight="semibold" :tone="factTone(fact.tone)">{{ fact.n }}</UiText>
          <UiText v-if="fact.of" size="sm" tone="muted">{{ fact.of }}</UiText>
        </Row>
      </template>
    </Row>

    <!-- What was recorded, as the few stills that say the most and a way to the rest. -->
    <MediaStrip v-if="artifacts.media.length" :items="artifacts.media" @open="viewing = { start: $event }" />

    <!-- Everything you go and look at, bordered because it is pressed. -->
    <template v-for="go in shown" :key="go.key">
      <UiLink
        v-if="go.url"
        :href="go.url"
        external
        tone="accent"
        :title="go.title"
      >
        <Row gap="1" align="center">
          <UiDot v-if="go.state" size="sm" :tone="liveTone(go.state)" :pulse="go.state === 'building'" />
          <AppIcon v-else :name="go.icon" :size="11" />
          <UiText size="xs" tone="accent">{{ go.label }}</UiText>
        </Row>
      </UiLink>
      <UiChip
        v-else
        tone="accent"
        size="xs"
        :title="go.title"
        @click="pressed(go)"
      >
        <UiDot v-if="go.state" size="sm" :tone="liveTone(go.state)" :pulse="go.state === 'building'" />
        <AppIcon v-else :name="go.icon" :size="11" />
        {{ go.label }}
      </UiChip>
    </template>

    <!-- And the rest behind one chip, rather than off the edge of the card. -->
    <template v-if="over.length">
      <UiChip
        ref="more"
        tone="accent"
        size="xs"
        :title="over.map((go) => go.label).join(', ')"
        :aria-expanded="moreOpen ? 'true' : 'false'"
        @click="moreOpen = !moreOpen"
      >
        +{{ over.length }}
        <AppIcon :name="moreOpen ? 'chevron-up' : 'chevron-down'" :size="11" />
      </UiChip>

      <DevPopover
        focus
        align="start"
        :open="moreOpen"
        :anchor="(more as any)?.$el || more"
        @close="moreOpen = false"
      >
        <Stack gap="1">
          <template v-for="go in over" :key="go.key">
            <UiLink
              v-if="go.url"
              role="menuitem"
              :href="go.url"
              external
              tone="default"
              :title="go.title"
              @click="moreOpen = false"
            >
              <Row gap="2" align="center">
                <AppIcon :name="go.icon" :size="12" />
                <UiText size="sm">{{ go.label }}</UiText>
              </Row>
            </UiLink>
            <UiButton
              v-else
              variant="tertiary"
              size="small"
              role="menuitem"
              :title="go.title"
              @click="pressed(go)"
            >
              <Row gap="2" align="center">
                <AppIcon :name="go.icon" :size="12" />
                <UiText size="sm">{{ go.label }}</UiText>
              </Row>
            </UiButton>
          </template>
        </Stack>
      </DevPopover>
    </template>

    <MediaViewer
      v-if="viewing"
      :items="artifacts.media"
      :start="viewing.start"
      @close="viewing = null"
    />
  </Row>
</template>
