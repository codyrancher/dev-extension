<script setup lang="ts">
/**
 * The failing checks, behind one control.
 *
 * A pull request with four failing e2e suites listed them all by name, and each name is
 * `e2e-test (admin, @adminUser, @navigation, @extensions)` - so four of them took two full rows
 * of the card, above the change they are about. The count is what you read; the names are what
 * you read next, and only sometimes.
 *
 * **This is only the failures now.** `N still running` and `N passed` were two more badges on the
 * same row, and the facts line draws those as text beside the rest of the arithmetic - see
 * CardEvidence, which is where the row's one voice lives. A badge that states a number is a fact;
 * this one opens a list, which is the only reason it is a control.
 *
 * **And it is on the identifier now.** It was a pill at the far end of the facts row while the
 * `PR #19220` it is a statement about sat in the header, a card's width away. `joined` draws it as
 * the second half of that identifier - see `.card__pr` in FocusCard, which owns the one border.
 */
import { computed, ref } from 'vue';
import AppIcon from './AppIcon.vue';
import CheckList from './CheckList.vue';
import DevPopover from '../DevPopover.vue';
import type { CardCheck, CardCi } from '../../focus-artifacts';

const props = defineProps<{
  /**
   * What the pull request says about its own checks: the counts, all of them.
   *
   * Every number on this badge row used to be a count of *display rows*. `ciOf` returns at
   * most six named failures, so `checks.filter(state === 'passed').length` was 1 on a pull request
   * with 40 passing checks and `failing.length` was 6 on one with 46 failures. Measured on two
   * live cards: `1 passed` where 40 passed, `1 passed` where 42 did. The rows are the names of
   * the failures; this is the arithmetic.
   */
  ci: CardCi;
  checks: CardCheck[];
  /**
   * The fact the card's 36px lede already said. See `claimed` in FocusCard.
   *
   * On a red-pr card the lede is `6 of 46 checks failing` and this badge read `6 failing` 10px
   * below it. CardEvidence has carried `claimed` for exactly this since the first StatPill said
   * `13 FILES` under a lede saying `13 files changed`; this was the one thing on the row it was
   * never passed to. The chevron stays - it is the only way to the names - and the number goes.
   */
  claimed?: string;
  /** Drawn as the second half of the card's identifier, which carries the border for both. */
  joined?: boolean;
}>();

/** Clicked rather than hovered, so reading the list does not depend on keeping the pointer still. */
const open = ref(false);
const badge = ref<HTMLElement | null>(null);

/** The ones with names, which is what the popover is for. See `ci` for how many there are. */
const named = computed(() => props.checks.filter((check) => check.state === 'failed'));
</script>

<template>
  <div class="ck" :class="{ 'ck--joined': joined }">
    <button
      v-if="ci.failing"
      ref="badge"
      type="button"
      class="u-pill ck__badge"
      :class="{ 'ck__badge--on': open }"
      :title="open ? 'Hide which ones' : 'See which ones are failing'"
      :aria-expanded="open ? 'true' : 'false'"
      @click="open = !open"
    >
      <AppIcon name="cross" :size="11" />
      {{ claimed === 'checks' ? 'which ones' : `${ ci.failing } failing` }}
      <AppIcon :name="open ? 'chevron-up' : 'chevron-down'" :size="11" />
    </button>

    <!--
      A DevPopover, because every box between this badge and the page clips it: `.ev`,
      `.card__facts`, `.card__body` and `.card` are all `overflow: hidden`, each for its own good
      reason, and the deck transforms the card besides.
    -->
    <DevPopover
      focus
      align="start"
      role="dialog"
      aria-label="Failing checks"
      :open="open && named.length > 0"
      :anchor="badge"
      @close="open = false"
    >
      <div class="ck__list">
        <CheckList :checks="named" :failing="ci.failing" />
      </div>
    </DevPopover>
  </div>
</template>

<style scoped>
/* The row's height, so a control on a line of facts is on the line. */
.ck { position: relative; display: inline-flex; align-items: center; height: var(--pill-h); flex: 0 0 auto; }

/*
 * `.u-pill` carries the box; this carries what makes it a check.
 *
 * The 24px here was wrong and said so in a comment - "the height everything else in the
 * evidence band is" - while its two neighbours on that row were 32px and 26px.
 */
.ck__badge {
  border: 1px solid color-mix(in srgb, var(--danger) 42%, transparent);
  background: transparent;
  color: var(--danger);
  font-family: var(--font);
  font-weight: 600;
  cursor: pointer;
}

.ck__badge:hover,
.ck__badge--on { background: color-mix(in srgb, var(--danger) 12%, transparent); }

/* Half of a control: the height, the border and the round ends are `.card__pr`'s. */
.ck--joined { height: auto; }

.ck--joined .ck__badge {
  height: 100%;
  padding: 0 var(--s3) 0 var(--s2);
  border: 0;
  border-radius: 0;
}

.ck__list { max-height: 60vh; overflow: hidden auto; }
</style>
