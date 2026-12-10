<script>
// Uniform icon glyph wrapper. `name` is an icon font class (`icon-checkmark`), or `dev-agent`: the Dev mark, the
// Claude Code mascot drawn inline (its path is components/ClaudeLogo.vue's, copied so ui/ imports nothing outside
// itself), the one mark for an agent whatever its CLI (nextup-cards-v3.md §3).
import { TONES, HUES } from '../tokens';

/** The marks drawn here rather than by the icon font. */
const DRAWN = {
  'dev-agent': {
    viewBox: '8 13 48 48',
    d:       'M19 14h26a8 8 0 0 1 8 8v22a8 8 0 0 1-8 8H19a8 8 0 0 1-8-8V22a8 8 0 0 1 8-8zm2 12v10h8V26zm14 0v10h8V26zM13 54h8v6h-8zm15 0h8v6h-8zm15 0h8v6h-8z',
  },
};

export default {
  name: 'UiIcon',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    name: {
      type:     String,
      required: true,
    },

    /** xs 11, sm 13, md 15, lg 18, xl 20 (a figure beside a 13/18 line, as an avatar is). */
    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['xs', 'sm', 'md', 'lg', 'xl'].includes(v),
    },

    tone: {
      type:      String,
      default:   'default',
      validator: (v) => TONES.includes(v),
    },

    spin: {
      type:    Boolean,
      default: false,
    },

    /** A categorical hue (`--dev-hue-*`) instead of a tone: the icon of a kind, matching its filter chip. */
    hue: {
      type:      String,
      default:   '',
      validator: (v) => !v || HUES.includes(v),
    },

    /**
     * What the icon says, when it says something the words beside it do not (the agent mark: "Agent waiting on
     * you"): it is then an image with this name and tooltip. Without it the icon is decoration, hidden from
     * assistive technology.
     */
    label: {
      type:    String,
      default: '',
    },
  },

  computed: {
    drawn() {
      return DRAWN[this.name] || null;
    },
  },
};
</script>

<template>
  <span
    v-if="drawn"
    class="ui-icon ui-icon--drawn"
    :class="[`ui-icon--size-${ size }`, hue ? `ui-icon--hue-${ hue }` : `ui-icon--tone-${ tone }`]"
    :role="label ? 'img' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    v-clean-tooltip="label || title || undefined"
    :data-icon="name"
  >
    <svg
      :viewBox="drawn.viewBox"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        fill-rule="evenodd"
        :d="drawn.d"
      />
    </svg>
  </span>
  <i
    v-else
    class="icon ui-icon"
    :class="[name, `ui-icon--size-${ size }`, hue ? `ui-icon--hue-${ hue }` : `ui-icon--tone-${ tone }`, { 'icon-spin': spin }]"
    :role="label ? 'img' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    v-clean-tooltip="label || title || undefined"
  />
</template>

<style lang="scss" scoped>
.ui-icon {
  margin:      0;
  line-height: 1;
  flex:        0 0 auto;

  &--size-xs { font-size: 11px; }
  &--size-sm { font-size: 13px; }
  &--size-md { font-size: 15px; }
  &--size-lg { font-size: 18px; }
  &--size-xl { font-size: 20px; }

  &--tone-default   { color: currentColor; }
  &--tone-muted     { color: var(--muted); }
  &--tone-accent    { color: var(--dev-accent); }
  &--tone-done      { color: var(--status-done); }
  &--tone-working   { color: var(--status-working); }
  &--tone-attention { color: var(--status-attention); }
  &--tone-asking    { color: var(--status-asking); }
  &--tone-waiting   { color: var(--status-waiting); }
  &--tone-error     { color: var(--status-error); }
  &--tone-info      { color: var(--status-info); }
  &--tone-idle      { color: var(--status-idle); }

  &--hue-violet { color: var(--dev-hue-violet); }
  &--hue-blue   { color: var(--dev-hue-blue); }
  &--hue-green  { color: var(--dev-hue-green); }
  &--hue-orange { color: var(--dev-hue-orange); }
  &--hue-red    { color: var(--dev-hue-red); }
  &--hue-teal   { color: var(--dev-hue-teal); }
  &--hue-gray   { color: var(--dev-hue-gray); }
  &--hue-mauve  { color: var(--dev-hue-mauve); }
}

/* A drawn mark is a box of its font size, square, the glyph filling it. */
.ui-icon--drawn {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  width:           1em;
  height:          1em;

  svg {
    display: block;
    width:   100%;
    height:  100%;
  }
}
</style>
