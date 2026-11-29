<script setup lang="ts">
/**
 * One thing waiting on you, as the card that nearly fills the page.
 *
 * The card owns its hue: `--kind` and `--kind-wash` are set here from the card definition's
 * kind, and everything inside - the chip, the primary button, the rule under the header, the
 * glow behind the card - reads them. That is what makes a deck legible while it is still
 * moving: the colour arrives before the words do.
 *
 * The body is composed rather than switched: a card draws the parts its task has, so a new kind
 * of work needs a definition (focus.ts) and not a new component. What a button does is the
 * definition's too - the card only says which one was pressed.
 *
 * What it has is `artifacts` - the things somebody would have gone and looked up before deciding
 * (see focus-artifacts.ts). A band of evidence across the top, and under it the one surface this
 * kind of work is actually about: the agent's review to pass over, the change to read, the
 * comments to answer, or the issue's own words. A card with none of them is still a card; it just
 * says less, which is honest for work that has nothing to show yet.
 */
import {
  computed, nextTick, ref, watch, onUnmounted,
} from 'vue';
import type { FocusTask, CardAction } from '../../focus';
import { isAgentic, promptKeyOf, promptTemplate, actionPrompt } from '../../focus';
import PromptEditor from '../PromptEditor.vue';
import InlineChat from '../chat/InlineChat.vue';
import ChatComposer from '../chat/ChatComposer.vue';
import { conversationHandle, paneCommand } from '../../conversations';
import { requestWorkspace } from '../../workspace-service';
import { startAgentSession } from '../../agent';
import { focusConversation } from '../../chat-focus';
import type { ConversationOrigin } from '../../agent';
import {
  Box, Card, Divider, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiCode, UiHeading, UiLink, UiText,
} from '../../ui';
import AppButton from './AppButton.vue';
import KindChip from './KindChip.vue';
import AppIcon from '../icons/AppIcon.vue';
import Markdown from './Markdown.vue';
import TextModal from './TextModal.vue';
import DevPopover from '../DevPopover.vue';
import CardEvidence from './CardEvidence.vue';
import CardChecks from './CardChecks.vue';
import SectionHead from './SectionHead.vue';
import IssueMarks from './IssueMarks.vue';
import * as cardVue from 'vue';
import { loadedCards } from '../../focus-cards';
import { componentFor, actionsFrom, CARD_COMPONENTS } from './card-api';
import type { CardApi } from './card-api';
import { devApi } from '../../reviews';
import { NO_ARTIFACTS, subjectOf } from '../../focus-artifacts';
import { DEFAULT_REPO } from '../../reviews';
import PrSheet from './PrSheet.vue';
import IssueSheet from './IssueSheet.vue';
import { workspaceIdentity } from '../../api';
import type { StageRowItem } from '../../stage-actions';
import type {
  CardArtifacts, CardComment, PoolIssue, BumpRow
} from '../../focus-artifacts';
import type { ReviewNote } from '../../focus-review';
import { requireSetup } from '../../setup-status';

const props = defineProps<{
  task: FocusTask;
  interactive?: boolean;
  busy?: boolean;
  /** Pinned tasks sit beside the deck rather than in it; the card says so and offers the way back. */
  pinned?: boolean;
  /**
   * The agent's comments, when this card's work is a review waiting for a pass.
   *
   * The card is where the pass happens rather than somewhere the card sends you: a comment
   * carries the lines it is about, so the judgement can be made here. See focus-review.ts; the
   * page loads them for the card on top and nothing else.
   */
  notes?: ReviewNote[];
  /**
   * Everything else this card's work has to show, read for the card on top and nothing else.
   *
   * Empty is the normal state for all but one card at a time, and an empty one draws nothing
   * rather than drawing a frame around nothing. See focus-artifacts.ts for what a card asks for
   * and Focus.vue for the one place that asks.
   */
  artifacts?: CardArtifacts;
  /**
   * Its artifacts are still being read.
   *
   * The card itself is drawn from the queue and needs nothing, so the title and the buttons are
   * there at once; what it is about takes a pull request's worth of calls. Saying so beats an
   * empty body that fills itself a second later, which reads as the card having nothing on it
   * right up until it does.
   */
  reading?: boolean;
  /** The review could not be read, as opposed to holding nothing. See `api.notesFailed`. */
  notesFailed?: boolean;
  /** Edited prompts by key; what a button sends if its key is in here. */
  prompts?: Record<string, string>;
  /**
   * The actions of the stage this card's workspace is at, as the standard view offers them.
   *
   * The deck's cards declared their own buttons and the rail had its own per stage, so one draft
   * PR offered different things depending on which view it was read in. Where the card's work is
   * a workspace at a stage, these replace the card's own - the same labels, the same order, the
   * same calls (stage-actions.ts) - and only the deck's own "put it off" stays beside them.
   */
  stage?: StageRowItem[] | null;
}>();

const emit = defineEmits<{
  (e: 'act', action: CardAction): void;
  (e: 'prompt-save', value: { key: string; text: string }): void;
  (e: 'prompt-reset', key: string): void;
  (e: 'ask'): void;
  (e: 'pin'): void;
  (e: 'resolve', value: { note: ReviewNote; verdict: string; body?: string }): void;
  (e: 'ask-code', value: { path: string; label: string; code: string; text: string }): void;
  (e: 'reply', value: { comment: CardComment }): void;
  (e: 'expand', value: { path: string; mark: [number, number] }): void;
  (e: 'take', issue: PoolIssue): void;
  (e: 'merge-bump', row: BumpRow): void;
  (e: 'about-bump', row: BumpRow): void;
  (e: 'about-issue', issue: PoolIssue): void;
  (e: 'ask-reviewer', who: string): void;
  (e: 'answer', value: { key: string; label: string }): void;
  (e: 'make-workspace'): void;
}>();

/**
 * The comment the pass is on, when the card is a pass.
 *
 * It decides what the evidence band shows. A review card's workspace holds everything every
 * comment was built from - eight recordings, of which one belongs to the comment you are reading
 * - so the band was showing the workspace rather than the comment, which is a different claim and
 * the wrong one. Pick a comment and the band is that comment's.
 */
const noteOn = ref<ReviewNote | null>(null);

/**
 * What the card's body says it is drawing. See `api.shell.showing`.
 *
 * Cleared when the card changes, because the next card's body reports on its own first render and
 * until it does the frame would otherwise be deciding from the last card's answer.
 */
const bodyShows = ref('');

/**
 * The diff viewer is the body, so the size of the change is not said above it.
 *
 * `2 files changed  +81 · −1` sat directly over a tree that lists those two files, each with its
 * own +/− pair. On any card whose body is the change itself - not only the ones whose lede is
 * `files` - the count and the pair are left off the facts row, and so is how many checks passed.
 * A check that failed or is still running, and what was recorded, stay.
 */
const diffShown = computed(() => bodyShows.value === 'files');

watch(() => props.notes, (found) => { noteOn.value = found?.[0] || null; }, { immediate: true });

/**
 * What arrived, before this card has had its say about it.
 *
 * It was split out from `art` because `art` and `surface` had each other as a dependency, and Vue
 * hands back `undefined` for the computed it is already inside: `art.value.agent` threw on the
 * first render of every card, the render aborted to a comment node, and the view was a header
 * saying "1 of 36 waiting" over an empty box. The dispatch has moved to CardSurface and that
 * cycle cannot form here any more, but the split stays - it is what the card api hands a module
 * (see `cardApi.artifacts`), and a body reading a value that depends on the body is the same trap
 * one level out.
 */
const base = computed<CardArtifacts>(() => props.artifacts || NO_ARTIFACTS);

const art = computed<CardArtifacts>(() => {
  /*
   * `noteOn` alone, where this asked `surface === 'pass'` as well.
   *
   * The shell no longer knows which surface a card drew, and it does not need to: `noteOn` is set
   * only through `api.shell.selected`, which only a pass ever calls, so a non-null one already
   * means the body is showing a finding.
   */
  if (!noteOn.value) {
    return base.value;
  }

  return {
    ...base.value,
    media: noteOn.value.media.map((item) => ({
      kind: item.kind, label: item.label, src: item.src, caption: item.caption, at: '',
    })),
  };
});

/** Waiting long enough that somebody is being held up by it. */
const overdue = computed(() => props.task.waitingHours >= 48);

/**
 * How many of the agent's findings you have said yes to, when this card is a pass.
 *
 * ReviewPass holds the verdicts - none of them has been written to GitHub - so this is the only
 * way the footer can know whether `Post the review` would post anything. See `anyKept` in
 * `visible`, and the comment there for what it cost not to know.
 */
const kept = ref(0);
/** Findings still undecided, reported by the pass. See `allKept`. */
const undecided = ref(0);

watch(() => props.task.key, () => { kept.value = 0; bodyShows.value = ''; });

/**
 * Whether a workspace could be made for this at all.
 *
 * Only where there is something to make one from: a pull request to review, or an issue to fix.
 * A bump, an advisory or a hand-written task has nothing a checkout could be of, and an offer
 * that cannot be taken is worse than no offer.
 */
const canMakeOne = computed(() => /#\d+/.test(props.task.what)
  && props.task.card.actions.some((action) => action.verb === 'review' || action.verb === 'fix'));

/**
 * The first action is the one the card is built around; the rest are sorted by what they are.
 *
 * Every action used to be an `lg` ghost button in one wrapping row: review-asked drew `Start a
 * review workspace` / `Open the build` / `Open the pull request` / `What changed?` / `Later` as
 * five identical 48px boxes over two rows, 125px of footer against 88px of body, and the card
 * gave no signal which of the five it wanted pressed. They are not five of a kind. One of them
 * is the decision; one is the question you might ask instead; two of them only open a tab
 * somewhere else, which is navigation and belongs on the provenance line with the rest of the
 * facts; and `Later` is the way out, which belongs at the far end away from the thing it is not.
 */
/**
 * Whether the work is in the state this action was written for. See `when` on CardAction.
 *
 * One condition, resolved in four lines, because the alternative shipped: the advisory card
 * offered "Take the patch" on an advisory whose own facts row said there was no patch, and that
 * button's prompt sends an agent off to open a pull request for a version nobody has published.
 */
function visible(action: CardAction): boolean {
  if (!action.when) {
    return true;
  }
  const a = base.value;
  /*
   * `mergeable` is the bumps card's version of the same fault the advisory card had.
   *
   * `Merge the green ones` filters out the majors and then refuses - "The only green one crosses
   * a major. Merge those from their own row" - so on the live pile, whose own lede reads `0 of 9
   * ready to merge` and whose hint reads `1 green, 1 of them major`, the 44px kind-coloured
   * primary behind a two-press confirm could do nothing but error. The card already knew; it is
   * the same `state === 'green' && !major` the lede counts.
   */
  /*
   * `anyKept` is the same fault a third time, and the most expensive of the three.
   *
   * `Post the review` was live on arrival on every review-pass card, and every one of them arrives
   * at `0 of 2 decided · 0 to post`. Pressing it runs `postTheReview` -> `submitReview` -> "Nothing
   * was left to post." -> `done(task)`, which also clears the card off the deck: the card's one
   * decision posted nothing and dismissed the work. Both live cards were in that state.
   *
   * The verdicts are ReviewPass's own state - nothing has been written to GitHub yet - so it says
   * how many it is keeping and this reads that. With nothing kept the primary falls through to
   * "Which ones matter?", which is the right first move at 0 decided.
   */
  const state: Record<NonNullable<CardAction['when']>, boolean> = {
    patched:   Boolean(a.advisory?.patched),
    unpatched: !a.advisory?.patched,
    mergeable: a.bumps.some((row) => row.state === 'green' && !row.major),
    anyKept:   kept.value > 0,
    /*
     * Every finding decided, which is when a review can actually be submitted.
     *
     * Not `kept === all`: a dropped finding is decided and not kept, so that would never come
     * true once one was dropped and the buttons would stay hidden with nothing left to do. The
     * pass reports what is still pending, and `submitReview` refuses on exactly that - so the
     * buttons now appear when they would succeed and not before.
     */
    allKept:   (props.notes || []).length > 0 && undecided.value === 0,
    suggested: Boolean(a.reviewers?.suggested.length),
  };

  return state[action.when];
}

/* ── A card held outside the bundle ───────────────────────────────────────────────────────── */

/**
 * The module for this card, when there is one.
 *
 * Keyed on the definition's id, so a ConfigMap named `dev-card-review-pass` takes over the card
 * `review-pass` by existing - no flag on the definition, nothing to keep in step. That is also
 * how a card is moved out of this bundle one at a time and how it is moved back: delete the map.
 */
const bundle = computed(() => loadedCards.value[props.task.card.id]);

/**
 * What the module is given. See card-api.ts.
 *
 * Built once, not computed, because `setup` runs once and holds whatever it is handed; the parts
 * that change are refs inside it. `artifacts` reads `base` and **not** `art` - `art` is downstream
 * of `surface`, and a body that read it would close the loop `art -> surface -> body -> art`,
 * which is the cycle that once resolved to `undefined` and rendered no cards at all.
 */
const cardApi: CardApi = {
  vue:         cardVue,
  task:        computed(() => props.task),
  artifacts:   computed(() => base.value),
  notes:       computed(() => props.notes || []),
  reading:     computed(() => Boolean(props.reading)),
  notesFailed: computed(() => Boolean(props.notesFailed)),
  interactive: computed(() => Boolean(props.interactive)),
  busy:        computed(() => Boolean(props.busy)),
  claimed:     computed(() => claimed.value),
  emit:        (event: string, payload?: any) => (emit as any)(event, payload),
  devApi,
  components:  CARD_COMPONENTS,
  shell:       {
    keeping:  (count: number) => { kept.value = Number(count) || 0; },
    undecided: (count: number) => { undecided.value = Number(count) || 0; },
    selected: (note: any) => { noteOn.value = note || null; },
    openText: (what: string) => { readOn.value = String(what || '') as typeof readOn.value; },
    showing:  (name: string) => { bodyShows.value = String(name || ''); },
  },
};

/** The body the module draws, or nothing - in which case the built-in surfaces below do. */
const bundleBody = computed(() => {
  const loaded = bundle.value;

  return loaded?.module && !loaded.error ? componentFor(loaded) : null;
});

/** GitHub calls and deletions: two presses here, as the deck asks before anything public. */
const STAGE_CONFIRMS = new Set(['markReady', 'merge', 'remove', 'requestChanges', 'shipWithComments', 'postComments', 'openApprove']);

/** A stage's row item as a card action: see `stage`. */
function fromStage(item: StageRowItem): CardAction {
  return {
    label:        item.label,
    verb:         'stage',
    run:          item.run,
    arg:          item.arg,
    skill:        item.skill,
    stagePrimary: item.isPrimary,
    ai:           item.ai,
    confirm:      STAGE_CONFIRMS.has(item.run),
  };
}

/** The ones this card is offering at all: the stage's own where there is one, else the definition's - or the module's. */
const shown = computed(() => {
  if (props.stage?.length) {
    return [...props.stage.map(fromStage), ...props.task.card.actions.filter((action) => action.verb === 'snooze')];
  }
  const own = actionsFrom(bundle.value, cardApi);

  return (own || props.task.card.actions).filter(visible);
});

/*
 * The big button. For a stage, the one the stage names, or none: a stage with nothing to press is
 * a real state in the rail - the work there is reading what the agent is doing - and promoting its
 * first skill to the big button would say otherwise.
 */
const primary = computed(() => (props.stage?.length ? shown.value.find((action) => action.stagePrimary) || null : shown.value[0] || null));
const others = computed(() => shown.value.filter((action) => action !== primary.value));

/**
 * Opens something somewhere else: a link, not a decision.
 *
 * `open` is one of these now. It used to post a prompt into the chat bar - see the `open` verb in
 * Focus.vue - so it was a decision-shaped button that went nowhere; now it is what it says, and
 * what it says is navigation. That also empties the old `more` list, which across all sixteen
 * shipped cards could only ever hold a single `open` and measured as appearing on 2 of 25 live
 * cards with one row in it: a popover, a chevron and a piece of state to hold one link. The
 * popover stays and holds the navigation instead, which is what it is worth having for.
 */
/**
 * Where a nav actually goes, so a card can stop offering its own identifier twice.
 *
 * `.card__ident` is an `<a>` to `task.url` on the head line, and the footer's third control was
 * `Open the pull request` - verb `url`, which `act` resolves to `task.url` and nothing else. Same
 * destination, 350px apart, on review-asked, bump, describe-pr and advisory. Measured on dot9 it
 * cost 203px, which is what pushed `Later` 45px past the card's edge; dropping it takes that row
 * from 983 back to 768. `open` is in here too because with no workspace it falls through to the
 * same link, and `share` opens a build, which is somewhere else.
 */
function target(action: CardAction): string {
  if (action.verb === 'url') {
    return props.task.url;
  }
  if (action.verb === 'open') {
    return props.task.workspace ? `ws:${ props.task.workspace }` : props.task.url;
  }

  return `build:${ action.kind || 'dashboard' }`;
}

const navs = computed(() => others.value
  .filter((action) => action.verb === 'url' || action.verb === 'share' || action.verb === 'open')
  .filter((action) => !(props.task.url && target(action) === props.task.url)));

/**
 * The decisions beside the primary, each as its own button.
 *
 * The footer had no place for these. It drew the primary, one question, the grouped menus, the
 * links and the snooze - so an action that was none of those, like the three ways of finishing a
 * review that are not the first one, rendered nowhere at all. They were only visible while they
 * were inside a `group`, which is a menu: a decision you have to open something to find.
 *
 * Not links (`navs` has those), not the snooze, not a question, and not something already in a
 * menu. What is left is a verb that does something to the work, which is what a button in this
 * row is for.
 */
const decisions = computed(() => others.value.filter((action) => !action.group
  && action.verb !== 'snooze'
  && action.verb !== 'ask'
  && !(action.verb === 'stage' && action.ai)
  && !navs.value.includes(action)));

/**
 * The one quieter question, beside the primary - and nothing where the primary is itself a question.
 *
 * The `v-else` under this used to draw a generic `Ask about this` whenever the definition offered
 * no second question, which on the five cards whose *primary* is an ask put two question buttons
 * side by side - `Who should review this?` + `Ask about this`, `Take the patch` + `Ask about this`
 * - with the chat bar 100px below reading `Ask about "<title>"`, which is the same control a third
 * time. Where the card has already asked, the bar is the general question.
 */
/*
 * The questions a card offers, all of them.
 *
 * This took the *first* ungrouped `ask` and drew that one, which was right while every card had
 * at most one - and silently dropped the second the moment a card wanted two: not in a menu,
 * not in `decisions` (which excludes `ask`), not anywhere. A card that declares an action and
 * sees nothing is the worst kind of missing.
 */
const asks = computed(() => others.value.filter((action) => (action.verb === 'ask' || (action.verb === 'stage' && action.ai)) && !action.group));

/** The first of them, for the places that only care whether there is one. */
const asked = computed(() => asks.value[0] || null);

/**
 * The things an agent can be set to that are one decision, each set behind one control.
 *
 * `group` on an action is the name of the control. The review card ends four ways - approve,
 * approve with comments, leave comments, ask for changes - and four sparkle buttons in a row is
 * the footer this card used to have; one of them standing beside the primary while the other
 * three went undrawn is what the single `asked` slot would have made of them.
 */
/*
 * The menus a card draws, by the `group` its actions name.
 *
 * Any verb, not just `ask`. This filtered on `ask` because every grouped action was a prompt
 * when it was written - and when the four ways a review ends became calls instead (`finish`),
 * all four fell out of their own menu and the control they belonged to drew nothing. A group is
 * "one decision with several answers"; which verb answers it is not the grouping's business.
 *
 * `agentic` per group, so the sparkle is a fact rather than a decoration: it used to be
 * hardcoded on this control and said "an agent does this" about four buttons that now post to
 * GitHub themselves.
 */
const groups = computed(() => {
  const found: { label: string; actions: CardAction[]; agentic: boolean }[] = [];
  const asks = !String(art.value.body || '').trim();

  for (const action of others.value.filter((other) => other.group)) {
    const group = found.find((one) => one.label === action.group);

    if (group) {
      group.actions.push(action);
      group.agentic = group.agentic || isAgentic(action, asks);
    } else {
      found.push({ label: String(action.group), actions: [action], agentic: isAgentic(action, asks) });
    }
  }

  return found;
});

/* Only an agentic one counts: a menu of GitHub calls is not this card offering to be asked. */
// A stage's row is the stage's, whole: it adds no "Ask about this" the standard view does not have.
const offersAsk = computed(() => Boolean(asked.value) || groups.value.some((group) => group.agentic) || primary.value?.verb === 'ask' || !!props.stage?.length);

/*
 * Whether the primary sets an agent working, and so carries the sparkle the ghost beside it has.
 *
 * The ghost has always had it and the primary never did, so a card whose first move was an agent -
 * "Fix it" over "Why is it red?" - marked the smaller of its two agentic buttons and left the
 * larger bare. `describe` is resolved here because only the card knows which way it goes: with no
 * description to write it asks an agent, and with one it writes to GitHub.
 */
const agenticPrimary = computed(() => isAgentic(primary.value, !String(art.value.body || '').trim()));

/**
 * Putting it off, on every card.
 *
 * This was the card's own snooze action or nothing, so the control existed only on the cards
 * whose module happened to list one - and a card you cannot put off is a card that has to be
 * dealt with now, which is not a thing the deck should decide for you. It belongs with the pin
 * beside it: both are things you do to a card's place in the deck rather than to the work, and
 * neither is the card's business to offer.
 *
 * A card that names its own snooze keeps it, hours and label and all - several mean something
 * by it, like the four hours on a card about an agent that has just stopped. The rest get this,
 * and `act` reads a snooze with no hours as eight.
 */
const later = computed<CardAction>(() => others.value.find((action) => action.verb === 'snooze')
  || { label: 'Later', verb: 'snooze' });

/** The places to go, open. */
const navOpen = ref(false);
const laterOpen = ref(false);
/** Which group of agent actions is open, by its name. */
const groupOpen = ref('');

/**
 * What each menu hangs from. They are DevPopovers - out of the card, which clips them and which
 * the deck transforms - and a press anywhere else or Escape closes them: all three opened and then
 * stayed open until the control that opened them was pressed again, the snooze menu over the next
 * card's title while you read it.
 */
const laterBox = ref<HTMLElement | null>(null);
const navBox = ref<HTMLElement | null>(null);
const groupBoxes: Record<string, HTMLElement | null> = {};

/** A group's menu closing takes any half-made confirmation in it along. */
function closeGroup() {
  groupOpen.value = '';
  confirming.value = '';
}

/*
 * What the snooze menu offers, beside the card's own default.
 *
 * The card decides its own `hours` (eight, unless its module says otherwise) and the icon
 * still does exactly that - these are the two the person picks deliberately instead. Kept to
 * two: a snooze menu is a thing you open knowing what you want, and a list of six is a
 * decision where a reflex should be.
 */
const LATER_OPTIONS: { hours: number; label: string }[] = [
  { hours: 1, label: 'In an hour' },
  { hours: 24, label: 'Tomorrow' },
];

/*
 * The ladder, the `surface` field and the reasoning behind both are in CardSurface.vue now, with
 * the branches they chose between. What is left here is the frame: the chip, the title, the lede,
 * the evidence band, the prose block and the footer.
 */


/**
 * What it says it is, when the card asked.
 *
 * `body` used to be the bottom rung of the ladder above - a surface of last resort - which meant
 * it never once drew on the three cards that ask for it. describe-pr wants `body` and `files`, so
 * the diff won and the description it is about to overwrite was fetched and discarded; same for
 * the review somebody asked you for, and for the card about who should review it. None of those
 * is a card where the prose is the *alternative* to the change: it is the sentence you read
 * before the change. So it is its own block above the surface, and the ladder no longer has a
 * 'prose' rung to lose.
 */
/*
 * Off `base`, not `art`.
 *
 * `art` reads `surface` (it swaps the media for the selected finding's), and `surface` now reads
 * the card's declared subject - which for an issue is its own words. Reading `art` here would put
 * `prose` in the cycle `base` exists to keep out of this file: `art` -> `surface` -> `prose` ->
 * `art`, which Vue answers with `undefined` and which cost this view a render that drew no cards
 * at all. `art` differs from `base` in exactly one field and it is not this one.
 */
const prose = computed(() => ((props.task.card.wants || []).includes('body') ? base.value.body : ''));

/**
 * Prose on the card, or prose over it.
 *
 * A description has no natural size - three lines on one pull request and two screens on the next
 * - so it was drawn as a block above the surface, capped at nine lines and scrolled. Measured,
 * that block came to 143px inside an 88px body on a review card and pushed the diff 517px off the
 * right-hand edge: the one thing the card existed to show was the one thing off screen, eaten by
 * a paragraph you could read 15% of.
 *
 * So prose never stacks above a surface again. Where there is a surface it is a 30px control on
 * the provenance line that says how much there is and opens it over the card (TextModal); where
 * there is none - an issue to pick up, a task somebody wrote down - the prose IS the surface and
 * fills the body, rendered, through the one markdown component.
 */
/* `said` is the words *as* the surface, which is what a card declares when that is its subject. */
const readsProse = computed(() => Boolean(prose.value) && (bodyShows.value === '' || bodyShows.value === 'said'));
const prosePill = computed(() => Boolean(prose.value) && !readsProse.value);

/** Whether there is a surface at all, for the box that gives one its floor. See `.card__surface`. */
/*
 * Reading, for long enough to be worth saying so.
 *
 * `reading` itself is not what the spinner hangs on. Almost every read finishes in well under
 * a second, and a spinner on each of those is a mark that appears and is gone again before it
 * can be looked at - which is worse than no mark at all, because the eye catches the movement
 * and finds nothing there. The flash was the complaint; the absence of any sign on a slow read
 * was the complaint about the fix.
 *
 * So the spinner waits. Nothing is drawn for the first `READING_AFTER_MS`, and a read that
 * finishes inside that window draws nothing at all, ever. Past it the card has clearly stopped
 * on something and a mark is news rather than noise - and by then it stays long enough to read.
 */
const READING_AFTER_MS = 450;

const readingLong = ref(false);
let readingTimer: ReturnType<typeof setTimeout> | null = null;

const clearReadingTimer = () => {
  if (readingTimer) {
    clearTimeout(readingTimer);
    readingTimer = null;
  }
};

watch(() => Boolean(props.reading), (now) => {
  clearReadingTimer();
  if (!now) {
    readingLong.value = false;

    return;
  }
  // False until the timer says otherwise: a card switching from one slow read straight into
  // another must not inherit the first one's spinner and look like it never stopped.
  readingLong.value = false;
  readingTimer = setTimeout(() => {
    readingLong.value = true;
    readingTimer = null;
  }, READING_AFTER_MS);
}, { immediate: true });

onUnmounted(clearReadingTimer);

const hasSurface = computed(() => Boolean(props.reading || readsProse.value || bodyShows.value || bundleBody.value));

/** What the prose is, named the way the card would name it. */
const proseLabel = computed(() => (art.value.issue ? 'What the issue asks for' : 'What it does'));

/*
 * `proseSize` lived here: `prose.length / 1000`, printed beside the control that opens the
 * description. While `readArtifacts` capped the body at 2400 characters it was not the size of
 * anything - it printed the identical "2.4k" on every long description in the deck, which is the
 * cap and not a quantity - and the modal it opened cut mid-sentence with nothing saying so. The
 * cap is 40,000 now and the body arrives whole (see `capBody` in focus-artifacts), so the honest
 * thing is a pill that says what it opens. A character count is not a number anybody has an
 * intuition for either way.
 */

/**
 * What was said on it, for the card whose subject is not what was said.
 *
 * The start-fix card asks you to commit a workspace to one issue and showed the issue's body and
 * nothing else - so on #13888, whose body is "There is clearly a margin error. Check the
 * screenshot.", the screenshot was withheld: it is in MSpencer87's comment, the head printed "2
 * comments" and offered no control that opened them, and "Read it all" opened the description
 * again (744px of the same one sentence). `commentsOf` and this want already existed for
 * fix-feedback; the card just never asked.
 *
 * Read over the card, through the one component for reading prose over a card. A comment is
 * markdown and so is a description, so there is nothing a second dialog would do differently -
 * and once Markdown.vue embeds a bare attachment URL, the picture of the bug is in here.
 */
const talk = computed(() => (bodyShows.value === 'talk' ? [] : base.value.comments));

const talkText = computed(() => talk.value
  .map((comment) => `**${ comment.author }**${ comment.path ? ` · \`${ comment.path }\`` : '' }\n\n${ comment.body }`)
  .join('\n\n---\n\n'));

/**
 * Open over the card, at the width prose is read at: the description, or what was said about it.
 *
 * One piece of state for both, because there is one dialog and only one of them can be open.
 */
const readOn = ref<'' | 'prose' | 'talk'>('');

watch(() => props.task.key, () => { readOn.value = ''; prOpen.value = false; issueOpen.value = false; });

/**
 * The pull request this card is about, and where it lives: what `PR #n` on the evidence line
 * opens, as the sheet that renders it in full, ticks its checklist and takes a review. The repo
 * is the one the card read it from, then the one its link names, then this product's own.
 */
const prOf = computed(() => {
  const number = art.value.pr?.number || subjectOf(props.task).pr;
  const named = /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(String(props.task.url || ''))?.[1] || '';

  return number ? { number, repo: art.value.pr?.repo || named || DEFAULT_REPO } : null;
});
const prOpen = ref(false);

/**
 * The issue, for a card with no pull request: the subject's own number, else the one its
 * workspace is the fix of, as its row says (step 17). What `Issue #n` on the evidence line opens.
 */
const issueOf = computed(() => {
  if (prOf.value) {
    return null;
  }
  const number = subjectOf(props.task).issue || (props.task.workspace ? workspaceIdentity(props.task.workspace).issue || 0 : 0);
  const named = /github\.com\/([^/]+\/[^/]+)\/issues\/\d+/.exec(String(props.task.url || ''))?.[1] || '';

  return number ? { number, repo: named || DEFAULT_REPO } : null;
});
const issueOpen = ref(false);

/**
 * The action that has been pressed once and is waiting to be meant.
 *
 * Posting a review and merging leave this cluster, and the whole motion of this view is pressing
 * the big button and moving on - so those two take two presses. Cleared when the card changes,
 * because a half-pressed button that survives the deck turning is a trap.
 */
const confirming = ref('');

/*
 * "Request a change", typed on the card.
 *
 * The rail's conversation has a box of its own on the page; a card has none, so pressing the
 * button turns the footer into one - the chat's own composer: Enter sends, Shift+Enter is a new
 * line, Escape puts the buttons back. The page sends it as typed to the workspace's conversation
 * (`requestChange` in Focus.vue). What was typed outlives a send that fails, so pressing the button
 * again has it back; one that works hands the card to the agent, and the card goes.
 */
const requesting = ref(false);
const requestText = ref('');
const requestBox = ref<{ focus: () => void } | null>(null);

function openRequest() {
  confirming.value = '';
  requesting.value = true;
  nextTick(() => requestBox.value?.focus());
}

function sendRequest() {
  const text = requestText.value.trim();

  if (!text || props.busy) {
    return;
  }
  requesting.value = false;
  emit('act', {
    label: 'Request a change', verb: 'stage', run: 'requestChange', ai: true, prompt: text,
  });
}

watch(() => props.task.key, () => {
  confirming.value = ''; navOpen.value = false; laterOpen.value = false; groupOpen.value = '';
  requesting.value = false; requestText.value = '';
});

/**
 * The prompt editor, opened by middle-clicking a button that sets an agent working.
 *
 * The same gesture as the workspace rail, because it is the same question - what does this
 * button actually send - and somebody who has learned it there should not have to learn it
 * again here. `PromptEditor` is the rail's editor, lifted out so both use one.
 */
const inspecting = ref<{ action: CardAction; key: string; template: string; shipped: string } | null>(null);
const promptBusy = ref('');
const promptError = ref('');

/*
 * Middle click on `mousedown`, so the browser's autoscroll never starts, and swallowed again
 * on `auxclick`, which is where the click itself lands. Only on buttons that set an agent
 * working: the others send no prompt, and offering to edit one would be offering nothing.
 */
function onAux(action: CardAction, event: MouseEvent) {
  // A request has no prompt behind it to edit: what it sends is what is typed each time.
  if (event.button !== 1 || action.run === 'requestChange' || !isAgentic(action, !String(art.value.body || '').trim())) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.type !== 'mousedown') {
    return;
  }
  const key = promptKeyOf(props.task.card?.id || '', action);

  promptError.value = '';
  inspecting.value = {
    action,
    key,
    template: promptTemplate(action, props.task.card?.id || '', props.prompts),
    shipped:  action.prompt || '',
  };
}

/** What goes into this card's prompts, with the values this card would send. */
const promptVars = computed(() => [
  { name: 'what', value: String(props.task.what || ''), about: 'The thing this card is about' },
  { name: 'workspace', value: String(props.task.workspace || ''), about: 'The checkout it runs in' },
  { name: 'needs', value: String(props.task.needs || ''), about: 'What the card says is wanted' },
  { name: 'url', value: String(props.task.url || ''), about: 'Where it is on GitHub' },
]);

async function savePrompt(text: string) {
  if (!inspecting.value) {
    return;
  }
  promptBusy.value = 'save';
  promptError.value = '';
  try {
    emit('prompt-save', { key: inspecting.value.key, text });
    inspecting.value = { ...inspecting.value, template: text };
  } catch (e) {
    promptError.value = (e as Error)?.message || String(e);
  } finally {
    promptBusy.value = '';
  }
}

function resetPrompt() {
  if (!inspecting.value) {
    return;
  }
  emit('prompt-reset', inspecting.value.key);
  inspecting.value = { ...inspecting.value, template: inspecting.value.shipped };
}

/** Run the draft once, without saving it: the usual reason to open this. */
function sendPrompt(text: string) {
  if (!inspecting.value) {
    return;
  }
  emit('act', { ...inspecting.value.action, prompt: text });
  inspecting.value = null;
}

/*
 * An AI action's conversation, on the card.
 *
 * It used to go to the bar at the bottom: the prompt was posted there, the card was marked as
 * waiting on that agent, and the answer arrived somewhere else entirely - so pressing a button
 * on a card sent you off the card to read what it did. One conversation at a time here, because
 * a card has one body and that is where this is drawn.
 *
 * Seeded and not sent. The prompt goes into the chat's own box as a draft, the way Discuss
 * does: a card's prompt is a good opening and rarely the whole question, and the press that
 * opens it should not also commit it.
 */
const asking = ref<{ label: string; session: string; opening: boolean; error: string; draft: string } | null>(null);

/**
 * A new conversation, every press.
 *
 * It looked for one by title first and returned to it. Wrong for this: a card's question is
 * asked about the card as it is now - a branch that has moved, a review that has had comments
 * since - and the second asking is a second question, not a continuation of the first. Reusing
 * one also meant the agent's own context from an earlier press silently steering the new
 * answer. The ones worth returning to are the review findings, and Discuss keeps those.
 */
async function conversationFor(title: string, from: ConversationOrigin = ''): Promise<{ id: string }> {
  const workspace = props.task.workspace;

  if (!workspace) {
    // ── onboarding: the coding agent, asked for here if it is not set up ──
    if (!await requireSetup(['agent'], 'Asking about this card starts your coding agent.')) {
      throw new Error('Not started: your coding agent is not set up yet.');
    }
    // ── end onboarding ──
    return { id: await startAgentSession('panel', from) };
  }

  // Registered by dev-api, the one place a workspace's conversations are started.
  const answer = await requestWorkspace({
    name: workspace, create: false, message: {
      title, prompt: '', from, find: 'none',
    },
  });

  return conversationHandle(answer.name, answer.conversation?.id || '', title);
}

async function askOnCard(action: CardAction) {
  const label = action.label || action.verb;

  asking.value = {
    label, session: '', opening: true, error: '', draft: '',
  };

  const set = (fields: Partial<{ session: string; opening: boolean; error: string; draft: string }>) => {
    asking.value = asking.value ? { ...asking.value, ...fields } : null;
  };

  try {
    // Which action on which card, in the id: `_focus-discuss-4` rather than another `-4`.
    const made = await conversationFor(`${ label } · ${ props.task.what }`.slice(0, 80), `focus-${ label }`);

    set({ session: made.id, draft: actionPrompt(action, props.task, props.prompts) });
    focusConversation(made.id);
  } catch (e) {
    set({ error: (e as Error)?.message || String(e) });
  } finally {
    set({ opening: false });
  }
}

function press(action: CardAction) {
  // Nothing to send until it is typed: the button opens the box. See `requesting`.
  if (action.verb === 'stage' && action.run === 'requestChange') {
    openRequest();

    return;
  }
  if (action.confirm && confirming.value !== action.label) {
    confirming.value = action.label;

    return;
  }
  confirming.value = '';
  /*
   * An `ask` is answered here; everything else is the page's. `describe` is the one verb whose
   * branch the card cannot decide - it writes through GitHub when there is a description to
   * write and asks an agent when there is not - so it stays with the page.
   */
  if (action.verb === 'ask') {
    askOnCard(action);

    return;
  }
  emit('act', action);
}

const labelOf = (action: CardAction) => (confirming.value === action.label ? `${ action.label } — sure?` : action.label);

/** One of a group, pressed. The menu stays open on the first of two presses, which is the asking. */
function pressGrouped(action: CardAction) {
  press(action);
  if (confirming.value !== action.label) {
    groupOpen.value = '';
  }
}

/**
 * The commits that arrived after your review, for the one card whose subject is a second look.
 *
 * `newSince` is the review's own timestamp, which `fromReviewing` already computed to decide the
 * rule; a commit without a parseable date is counted as new, because the alternative is quietly
 * dropping work from a list whose entire job is to be complete.
 */
const fresh = computed(() => {
  const at = Date.parse(props.task.newSince || '');

  if (!Number.isFinite(at)) {
    return [];
  }

  return base.value.commits.filter((commit) => !(Date.parse(commit.at) <= at));
});

/** Days, where hours stop being a number anybody reads. */
const waited = computed(() => (props.task.waitingHours >= 48
  ? `${ Math.round(props.task.waitingHours / 24) } days`
  : `${ props.task.waitingHours }h`));

/**
 * The size of the change, as words rather than as three pills.
 *
 * It was `StatPill files / added / removed` in the evidence band and `StatPill priority / waiting
 * / workspace` under the body, and the header said two of those a second time: `waiting 3 days`
 * as a badge and again as a pill, the workspace as a button and again as a pill, and - on a card
 * about a pull request - `priority 118`, which is the ranking's own arithmetic and not a fact
 * about the work. Four restatements of the same four facts is why the header grew to 221px of a
 * 484px card. One 13px line, once.
 */
/*
 * The headline number, which is the one thing on this card you can read from across the room.
 *
 * Every kind in the deck has exactly one and all of them were 18-26px pills in a row of equals:
 * 928 days open, 6 of 46 checks failing, 8 findings waiting on a verdict, 1 green bump of 9, 100
 * issues nobody has taken, HIGH. `--t-xl`, `--t-2xl` and `--t-3xl` were declared and used by
 * nothing in the deck, so the largest type on a screen whose whole premise is one thing at a time
 * was the 19px title. The card says which number it is (`lede` on CardDef); this reads it off
 * whatever came back, and answers null where the artifact is not in yet - a slot that fills in
 * under you is worse than a slot that was never there.
 */
/*
 * `word` is the one lede that is not a quantity.
 *
 * `.card__lede-n` is `--t-2xl` at 650 with `font-variant-numeric: tabular-nums` and
 * `letter-spacing: -0.03em` - a type treatment built for a number - and the advisory card puts
 * "high" in it. Measured on dot21: n = "high", of = "patch available", which at 36px in `--danger`
 * over its own subtitle reads as an unfinished string rather than as a verdict. A severity is a
 * verdict, so it gets the treatment a verdict wants: caps, `--t-xl`, normal tracking and the kind
 * wash behind it. Same slot, same place in the card, legible as what it is.
 */
const lede = computed<{ n: string; of: string; tone: 'kind' | 'good' | 'bad' | 'warn'; word?: boolean } | null>(() => {
  const a = art.value;

  switch (props.task.card.lede) {
  case 'waited':
    return props.task.waitingHours
      ? { n: waited.value, of: 'waiting', tone: overdue.value ? 'bad' : 'kind' }
      : null;

  /*
   * The pull request's counts, not the number of rows the card happened to draw.
   *
   * `a.checks` is at most six named failures - see `ciOf` - so this read `6 of 7 checks
   * failing` at 36px directly over its own summary line `6 of 46 checks failing`, and on the next
   * card `1 of 2` over `1 of 43`. The one number a card is built to be read from across the room
   * contradicted the sentence under it, and a pull request with more than six failures would have
   * said `6 failing` for ever. `a.ci` is what GitHub says; the rows are only the names.
   */
  case 'checks': {
    const ci = a.ci;

    if (!ci) {
      return null;
    }

    return ci.failing
      ? { n: `${ ci.failing } of ${ ci.total }`, of: 'checks failing', tone: 'bad' }
      : { n: String(ci.passed), of: 'checks passed', tone: 'good' };
  }

  case 'findings': {
    const n = props.notes?.length || 0;

    return n ? { n: String(n), of: n === 1 ? 'finding to judge' : 'findings to judge', tone: 'kind' } : null;
  }

  case 'comments':
    return a.comments.length
      ? { n: String(a.comments.length), of: a.comments.length === 1 ? 'comment' : 'comments', tone: 'kind' }
      : null;

  case 'files':
    return a.stat?.files && !diffShown.value
      ? { n: String(a.stat.files), of: a.stat.files === 1 ? 'file changed' : 'files changed', tone: 'kind' }
      : null;

  case 'commits':
    return a.commits.length
      ? { n: String(a.commits.length), of: a.commits.length === 1 ? 'commit' : 'commits', tone: 'kind' }
      : null;

  /*
   * The commits that arrived after your review, which is the number the card is about.
   *
   * `commits` would be every commit on the branch - which is what the first review covered, and
   * what this card used to lead with as "157 files changed". See `newSince` on PriorityItem.
   */
  case 'fresh': {
    const n = fresh.value.length;

    if (n) {
      return { n: String(n), of: n === 1 ? 'new commit' : 'new commits', tone: 'kind' };
    }

    /*
     * Nothing it can tell is new, so the wait.
     *
     * Measured on PR #19217: the surface draws "Since your review · 12 commits" - so `newSince`
     * arrived and the marking works - and none of the twelve is newer than the review. The cause
     * is upstream of this view: `detail.commits` comes from `GET /pulls/N/commits?per_page=100`
     * with no page parameter, which returns the *first* hundred of a branch with more than that,
     * and `readArtifacts` then keeps the last twelve of those. On a big pull request those twelve
     * are commits 89-100, not the newest twelve. That is a paginated fetch in dev-api and not a
     * number this file can mend.
     *
     * A lede that resolves to nothing leaves the card with no 36px number at all, which is worse
     * than the second-best one - so this falls back the way the rest of this family already leads.
     */
    return props.task.waitingHours
      ? { n: waited.value, of: 'waiting', tone: overdue.value ? 'bad' : 'kind' }
      : null;
  }

  case 'bumps': {
    if (!a.bumps.length) {
      return null;
    }
    const ready = a.bumps.filter((row) => row.state === 'green' && !row.major).length;

    return { n: `${ ready } of ${ a.bumps.length }`, of: 'ready to merge', tone: ready ? 'good' : 'warn' };
  }

  case 'pool':
    return a.pool.length ? { n: String(a.pool.length), of: 'nobody has taken', tone: 'kind' } : null;

  case 'severity':
    return a.advisory?.severity
      ? {
        n:    a.advisory.severity,
        of:   a.advisory.patched ? 'patch available' : 'no patch yet',
        tone: ['critical', 'high'].includes(a.advisory.severity) ? 'bad' : 'warn',
        word: true,
      }
      : null;

  default:
    return null;
  }
});

/**
 * The fact the lede owns, which is the fact nothing else on this card may repeat.
 *
 * One number, once. Measured across the deck: the header's overdue pill said `waiting 929 days`
 * 20px above a lede reading `929 days waiting` on 8 of 26 cards (and IssueMarks said `1039d old`
 * as a third copy); the first StatPill said `13 FILES` 50px from a lede reading `13 files
 * changed` on 10 more; and the advisory's severity badge said `HIGH` 40px from a lede reading
 * `high`. Saying a number twice in one glance is what makes a card read as generated rather than
 * written, and it cost about 90px of strip.
 *
 * Passed down as one name rather than four booleans: the card's definition already says which of
 * its numbers is the headline (`lede` on CardDef), so every part that can draw that same number
 * is handed the name and leaves it out. Null where the lede did not resolve - a card whose
 * headline number has not arrived is a card where the duplicate is the only copy.
 */
const claimed = computed(() => (lede.value ? props.task.card.lede || '' : ''));

/**
 * Whether the facts row has anything on it.
 *
 * The same test CardEvidence makes about the artifacts, plus the card's own two pills. Asked here
 * because `.card__body` is a column with a `--s4` gap: a facts row that renders empty is not
 * invisible, it is sixteen pixels off the surface - which is the shape of mistake this card has
 * been paying for all along.
 */
const hasFacts = computed(() => {
  const a = art.value;

  return Boolean(lede.value
    || prosePill.value
    || talk.value.length
    || (!overdue.value && props.task.waitingHours)
    || (a.stat && !diffShown.value)
    || a.ci?.pending
    || (a.ci?.passed && !diffShown.value)
    || a.live.length
    || a.media.length
    || a.reviewers?.approved.length);
});

/**
 * Whether the facts row holds thumbnails, which is the one thing on it taller than a line.
 *
 * Guessed while the card is being read, from what it asked for: a card that wants `media` for a
 * workspace nearly always gets some, and a row that is the right height from the start and then
 * fills in moves nothing, where one that grows a second later moves the whole surface.
 */
const shots = computed(() => (props.reading
  ? Boolean(props.task.workspace && (props.task.card.wants || []).includes('media'))
  : art.value.media.some((item) => item.kind !== 'text')));

/** How long it has sat, unless that is what the lede says - in which case this is the same string. */
const waitedOnLine = computed(() => (!overdue.value && props.task.waitingHours && claimed.value !== 'waited'
  ? `${ waited.value }`
  : ''));

</script>

<template>
  <Card as="article" pad="5" gap="4" fill>
    <Stack gap="2">
      <Row gap="2" align="center" justify="between">
        <Row gap="2" align="center" wrap fill>
          <KindChip :kind="task.card.kind" :word="task.card.chip" />

          <UiBadge v-if="task.workspace" size="sm" tone="muted" :title="task.workspace">
            <AppIcon name="tasks" :size="11" />
            {{ task.workspace }}
          </UiBadge>
          <UiChip
            v-else-if="canMakeOne"
            size="xs"
            title="Make a workspace for this and start"
            @click="emit('make-workspace')"
          >
            <AppIcon name="plus" :size="11" />
            No workspace
          </UiChip>

          <Row gap="1" align="center">
            <UiLink
              v-if="task.url"
              :href="task.url"
              external
              tone="default"
              :title="`Open ${ task.what }`"
            >
              <UiText size="xs" mono>{{ task.what }}</UiText>
            </UiLink>
            <UiText v-else size="xs" tone="muted" mono :title="task.what">{{ task.what }}</UiText>
            <CardChecks v-if="art.ci?.failing" joined :ci="art.ci" :checks="art.checks" />
          </Row>

          <UiBadge v-if="overdue && claimed !== 'waited'" size="sm" tone="error">
            <AppIcon name="clock" :size="13" />
            waiting {{ waited }}
          </UiBadge>
        </Row>

        <Row v-if="interactive" gap="2" align="center">
          <Row ref="laterBox" gap="1" align="center">
            <UiChip
              size="xs"
              :title="labelOf(later) || 'Put it off'"
              @click="press(later)"
            >
              <AppIcon name="snooze" :size="13" />
            </UiChip>
            <UiChip
              size="xs"
              :selected="laterOpen"
              :aria-expanded="laterOpen ? 'true' : 'false'"
              title="Put it off for a set time"
              @click="laterOpen = !laterOpen"
            >
              <AppIcon name="chevron-down" :size="10" />
            </UiChip>

            <DevPopover
              focus
              :open="laterOpen"
              :anchor="(laterBox as any)?.$el || laterBox"
              @close="laterOpen = false"
            >
              <Stack gap="1">
                <UiButton
                  v-for="option in LATER_OPTIONS"
                  :key="option.hours"
                  variant="tertiary"
                  size="small"
                  @click="laterOpen = false; press({ ...later, hours: option.hours })"
                >
                  <Row gap="2" align="center">
                    <AppIcon name="snooze" :size="12" />
                    <UiText size="sm">{{ option.label }}</UiText>
                  </Row>
                </UiButton>

                <Divider />

                <UiButton
                  variant="tertiary"
                  size="small"
                  title="Take it out of the deck"
                  @click="laterOpen = false; press({ label: 'Skip', verb: 'done' })"
                >
                  <Row gap="2" align="center">
                    <AppIcon name="cross" :size="12" />
                    <UiText size="sm">Skip it</UiText>
                  </Row>
                </UiButton>
              </Stack>
            </DevPopover>
          </Row>

          <UiChip
            size="xs"
            :selected="pinned"
            :title="pinned ? 'Put it back in the deck' : 'Keep it beside the deck'"
            :aria-pressed="pinned ? 'true' : 'false'"
            @click="emit('pin')"
          >
            <AppIcon name="pin" :size="13" />
          </UiChip>
        </Row>
      </Row>

      <UiHeading :level="2" :title="task.title || task.what">{{ task.title || task.what }}</UiHeading>

      <UiText v-if="task.card.summary" as="p" size="sm" tone="muted">
        {{ task.needs }}<UiText v-if="task.summary && task.summary !== task.needs" size="sm" tone="muted"> — {{ task.summary }}</UiText>
      </UiText>
    </Stack>

    <Divider />

    <Stack gap="3" fill>
      <Row v-if="hasFacts || reading" gap="3" align="center" wrap>
        <Row v-if="lede" gap="2" align="baseline">
          <UiText
            size="lg"
            weight="bold"
            :tone="lede.tone === 'bad' ? 'error' : (lede.tone === 'good' ? 'done' : (lede.tone === 'warn' ? 'attention' : 'accent'))"
          >{{ lede.n }}</UiText>
          <UiText size="xs" tone="muted">{{ lede.of }}</UiText>
        </Row>

        <CardEvidence
          :artifacts="art"
          :claimed="claimed"
          :diff="diffShown"
          :waited="waitedOnLine"
          :prose="prosePill ? proseLabel : ''"
          :talk="talk.length"
          :pr="prOf?.number || 0"
          :issue="issueOf?.number || 0"
          @read="readOn = 'prose'"
          @talk="readOn = 'talk'"
          @pr="prOpen = true"
          @issue="issueOpen = true"
        />
      </Row>

      <Stack v-if="hasSurface" gap="3" fill>
        <Stack v-if="readsProse && !reading" gap="2" fill>
          <SectionHead :label="proseLabel" :icon="art.issue ? 'tasks' : 'pencil'">
            <IssueMarks v-if="art.issue" :issue="art.issue" :claimed="claimed" />
            <UiButton
              v-if="prose"
              variant="tertiary"
              size="small"
              @click="readOn = 'prose'"
            >Read it all</UiButton>
          </SectionHead>
          <Box fill scroll="y">
            <Markdown :text="prose" />
          </Box>
        </Stack>

        <Box v-if="reading" fill pad="4">
          <Row justify="center" align="center">
            <AppIcon v-if="readingLong" name="spinner" :size="20" />
          </Row>
        </Box>

        <Stack v-else-if="bundleBody" fill>
          <component
            :is="bundleBody"
            :key="bundle.generation"
            :api="cardApi"
          />
        </Stack>

        <Card v-else-if="bundle && bundle.error" pad="3" tone="warning">
          <Row gap="3" align="start">
            <AppIcon name="cross" :size="18" />
            <Stack gap="1" fill>
              <UiText as="p" size="sm" weight="semibold">This card would not load.</UiText>
              <UiCode block>{{ bundle.error }}</UiCode>
            </Stack>
          </Row>
        </Card>
      </Stack>

      <Card v-if="asking" pad="3" gap="2" tone="raised">
        <Row gap="2" align="center">
          <UiText size="sm" weight="semibold">{{ asking.label }}</UiText>
          <Spacer />
          <UiButton variant="tertiary" size="small" @click="asking = null">Close</UiButton>
        </Row>
        <UiText v-if="asking.opening" as="p" size="xs" tone="muted">Opening a conversation…</UiText>
        <UiText v-else-if="asking.error" as="p" size="xs" tone="error">{{ asking.error }}</UiText>
        <InlineChat
          v-else-if="asking.session"
          :key="asking.session"
          :session="asking.session"
          :command="task.workspace ? paneCommand(task.workspace, asking.session) : null"
          :draft-text="asking.draft"
          :live="interactive"
        />
      </Card>
    </Stack>

    <Divider />

    <Row ref="footBox" gap="2" align="center" wrap>
      <Row
        v-if="requesting"
        gap="2"
        align="center"
        fill
        @keydown.esc.stop.prevent="requesting = false"
      >
        <Row fill>
          <ChatComposer
            ref="requestBox"
            v-model="requestText"
            placeholder="What should change? It goes to the workspace's conversation and the agent starts on it."
            :can-send="!!requestText.trim() && !busy"
            :sending="busy"
            @send="sendRequest"
          />
        </Row>
        <AppButton
          variant="quiet"
          size="md"
          @click="requesting = false"
        >Cancel</AppButton>
      </Row>
      <template v-else>
        <AppButton
          v-if="primary"
          variant="kind"
          size="lg"
          :icon="agenticPrimary ? 'sparkle' : undefined"
          icon-after="arrow-right"
          :busy="busy || reading"
          @click="press(primary)"
          @mousedown="onAux(primary, $event)"
          @auxclick="onAux(primary, $event)"
        >{{ labelOf(primary) }}</AppButton>

        <AppButton
          v-for="action in decisions"
          :key="action.label"
          variant="ghost"
          size="md"
          :busy="busy"
          @click="press(action)"
          @mousedown="onAux(action, $event)"
          @auxclick="onAux(action, $event)"
        >{{ labelOf(action) }}</AppButton>

        <template v-if="asks.length">
          <AppButton
            v-for="action in asks"
            :key="action.label"
            variant="ghost"
            size="md"
            icon="sparkle"
            :busy="busy"
            @click="press(action)"
            @mousedown="onAux(action, $event)"
            @auxclick="onAux(action, $event)"
          >{{ labelOf(action) }}</AppButton>
        </template>
        <AppButton
          v-else-if="!offersAsk"
          variant="ghost"
          size="md"
          icon="sparkle"
          @click="emit('ask')"
        >
          Ask about this
        </AppButton>

        <Box
          v-for="group in groups"
          :key="group.label"
          :ref="(el) => { groupBoxes[group.label] = el as HTMLElement | null; }"
        >
          <AppButton
            variant="ghost"
            size="md"
            :icon="group.agentic ? 'sparkle' : undefined"
            icon-after="chevron-down"
            :aria-expanded="groupOpen === group.label ? 'true' : 'false'"
            @click="groupOpen = groupOpen === group.label ? '' : group.label"
          >{{ group.label }}</AppButton>

          <DevPopover
            focus
            align="start"
            side="above"
            :open="groupOpen === group.label"
            :anchor="(groupBoxes[group.label] as any)?.$el || groupBoxes[group.label]"
            @close="closeGroup"
          >
            <Stack gap="1">
              <UiButton
                v-for="action in group.actions"
                :key="action.label"
                variant="tertiary"
                size="small"
                role="menuitem"
                @click="pressGrouped(action)"
                @mousedown="onAux(action, $event)"
                @auxclick="onAux(action, $event)"
              >
                <Row gap="2" align="center">
                  <AppIcon v-if="group.agentic" name="sparkle" :size="12" />
                  <UiText size="sm">{{ labelOf(action) }}</UiText>
                </Row>
              </UiButton>
            </Stack>
          </DevPopover>
        </Box>

        <AppButton
          v-if="navs.length === 1"
          variant="quiet"
          size="md"
          icon="expand"
          @click="press(navs[0])"
        >{{ navs[0].label }}</AppButton>

        <Box v-else-if="navs.length" ref="navBox">
          <AppButton
            variant="quiet"
            size="md"
            icon="expand"
            icon-after="chevron-down"
            :aria-expanded="navOpen ? 'true' : 'false'"
            @click="navOpen = !navOpen"
          >Elsewhere</AppButton>

          <DevPopover
            focus
            align="start"
            side="above"
            :open="navOpen"
            :anchor="(navBox as any)?.$el || navBox"
            @close="navOpen = false"
          >
            <Stack gap="1">
              <UiButton
                v-for="action in navs"
                :key="action.label"
                variant="tertiary"
                size="small"
                role="menuitem"
                @click="navOpen = false; press(action)"
              >
                <Row gap="2" align="center">
                  <AppIcon name="expand" :size="12" />
                  <UiText size="sm">{{ action.label }}</UiText>
                </Row>
              </UiButton>
            </Stack>
          </DevPopover>
        </Box>
      </template>
    </Row>

    <TextModal
      v-if="inspecting"
      fit
      :title="`${ inspecting.action.label || inspecting.action.verb }: what it sends`"
      @close="inspecting = null"
    >
      <PromptEditor
        :template="inspecting.template"
        :shipped="inspecting.shipped"
        :vars="promptVars"
        :token="(name) => `{${ name }}`"
        :busy="promptBusy"
        :error="promptError"
        @close="inspecting = null"
        @send="sendPrompt($event)"
        @save="savePrompt($event)"
        @reset="resetPrompt"
      />
    </TextModal>

    <TextModal
      v-if="readOn"
      :title="readOn === 'talk' ? `What was said · ${ talk.length } ${ talk.length === 1 ? 'comment' : 'comments' }` : proseLabel"
      :text="readOn === 'talk' ? talkText : prose"
      :at="task.what"
      @close="readOn = ''"
    />

    <PrSheet
      v-if="prOpen && prOf"
      :pr="prOf.number"
      :repo="prOf.repo"
      @close="prOpen = false"
    />

    <IssueSheet
      v-if="issueOpen && issueOf"
      :issue="issueOf.number"
      :repo="issueOf.repo"
      @close="issueOpen = false"
    />
  </Card>
</template>
