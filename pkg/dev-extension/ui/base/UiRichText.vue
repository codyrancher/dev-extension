<script>
// Trusted HTML / rendered markdown container with shared prose, inline, monospace, or ghost-overlay styling.
import { h, render } from 'vue';
import UiButton from './UiButton.vue';
import UiCopyButton from './UiCopyButton.vue';
import { decorateCopyBlocks } from '../copy.mjs';

/** The fade at a clamp's foot, in px: text under it is as good as hidden, so focus there opens it too. */
const CLAMP_FADE = 24;

let clampIds = 0;

export default {
  name: 'UiRichText',

  components: { UiButton },

  props: {
    html: {
      type:    String,
      default: '',
    },

    mono: {
      type:    Boolean,
      default: false,
    },

    /** Prose text size scale ('sm', 'md', 'lg'). */
    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['sm', 'md', 'lg'].includes(v),
    },

    /** Inline single-line truncated HTML (e.g. tool call summary with linked paths). */
    inline: {
      type:    Boolean,
      default: false,
    },

    /** Transparent overlay matching a borderless textarea for inline marks and image thumbnails. */
    ghost: {
      type:    Boolean,
      default: false,
    },

    /**
     * A still picture of a text another stylesheet draws (a note on its card), clipped at this height (a CSS length) and
     * fading there when there is more: none of this one's type or spacing, and nothing in it to press or tab to.
     */
    preview: {
      type:    String,
      default: '',
    },

    /**
     * A conversation's text: as wide as its turn, with no prose cap (the person asked for text that fills
     * the width), and so more leading (12/18, 13/20, 14/22) and 6px paragraphs to keep a long line followable.
     */
    transcript: {
      type:    Boolean,
      default: false,
    },

    /**
     * Clip taller text at this height (a CSS length, e.g. '160px') with a 24px fade to the ground under it, and a
     * link under that to show it whole ("Show less" once open). '' shows it whole; text no taller shows no link.
     */
    clamp: {
      type:    String,
      default: '',
    },

    /** The clamp's link while the text is clipped. */
    clampLabel: {
      type:    String,
      default: 'Show the whole description',
    },

    /**
     * A copy control in the corner of every code block ("Copy code": its code, without fences or language) and every
     * quote ("Copy quote": without its `>` markers), from the source the markup carries in `data-copy` (chat.ts's
     * renderMarkdown), else the text as drawn. On a desktop it shows while the block is hovered or focused.
     */
    copyable: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:open'],

  data() {
    return {
      /** Shown whole by the person (the link, or focus moving into the hidden part). */
      open:      false,
      /** Taller than the clamp, measured: only then is there anything to show. */
      overflows: false,
      clampId:   `ui-rich-clamp-${ ++clampIds }`,
    };
  },

  computed: {
    classes() {
      return [
        `ui-rich--size-${ this.size }`,
        {
          'ui-rich--mono':       this.mono,
          'ui-rich--inline':     this.inline,
          'ui-rich--ghost':      this.ghost,
          'ui-rich--transcript': this.transcript,
        },
      ];
    },

    clipped() {
      return !!this.clamp && !this.open;
    },
  },

  watch: {
    html() {
      this.$nextTick(() => this.measure());
    },

    clamp(now) {
      this.$nextTick(() => (now ? this.observe() : this.unobserve()));
    },
  },

  mounted() {
    if (this.clamp || this.preview) {
      this.observe();
    }
    this.decorate();
    this.checkMedia();
  },

  // After every render, not only a change of `html`: the clamp swaps the element the text is in.
  updated() {
    this.decorate();
    this.checkMedia();
  },

  beforeUnmount() {
    this.unobserve();
    this.copySlots?.forEach((slot) => render(null, slot));
    this.copySlots = [];
  },

  methods: {
    /**
     * The corner copy controls (`copyable`). They are drawn into the markup `v-html` wrote, which Vue does not own, so
     * they are mounted here with the app's own context and unmounted here: those whose block a new `html` replaced, or
     * all of them once the text is no longer copyable.
     */
    decorate() {
      const root = this.$refs.body;

      this.copySlots = (this.copySlots || []).filter((slot) => {
        if (this.copyable && root?.contains(slot)) {
          return true;
        }
        render(null, slot);

        return false;
      });
      if (!this.copyable || !root) {
        return;
      }
      this.copySlots.push(...decorateCopyBlocks(root, (slot, block) => {
        const control = h(UiCopyButton, {
          text: block.text, label: block.label, selects: block.select, placement: 'corner', reveal: true,
        });

        control.appContext = this.$.appContext;
        render(control, slot);
      }));
    },

    /**
     * A recording this browser cannot play goes straight to its way out, by the type its frame carries (workspace-rail.ts
     * videoFrame): WebM on an iPhone, which would otherwise be an empty frame with a play mark that does nothing.
     */
    checkMedia() {
      for (const frame of this.$refs.body?.querySelectorAll?.('.md-video[data-type]') || []) {
        const video = frame.querySelector('video');

        if (frame.dataset.type && video?.canPlayType && video.canPlayType(frame.dataset.type) === '') {
          this.mediaWayOut(frame);
        }
      }
    },

    /**
     * The frame's hidden link to the recording (on GitHub, for an attachment), shown in the frame's place. `why` is the
     * browser's own reason, kept on the link as `data-error`, because a phone has no console to ask afterwards.
     */
    mediaWayOut(frame, why = '') {
      const way = frame.querySelector(':scope > .md-video__fallback');

      if (way) {
        if (why) {
          way.dataset.error = why;
        }
        way.hidden = false;
        frame.replaceWith(way);
      }
    },

    /**
     * A recording that fails to load, the still's or the player's (a 502, a type it cannot decode): played from the
     * frame's other address first (videoFrame's `data-alt`, GitHub's own), once, and only when that fails too is the link
     * shown. One failed load used to be the link at once, before anyone had pressed play.
     */
    onMediaError(event) {
      const media = event.target;
      const frame = /^(VIDEO|SOURCE)$/.test(media?.tagName || '') ? media.closest('.md-video') : null;

      if (!frame) {
        return;
      }
      const alt = frame.dataset.alt;

      if (alt && media.tagName === 'VIDEO') {
        const playing = frame.classList.contains('md-video--inline');

        delete frame.dataset.alt;
        frame.dataset.video = alt;
        media.src = playing ? alt : `${ alt }#t=2`;
        if (playing) {
          media.play?.()?.catch?.(() => { /* its own controls are there to press */ });
        }

        return;
      }
      this.mediaWayOut(frame, media.error ? `${ media.error.code } ${ media.error.message || '' }`.trim() : '');
    },

    /**
     * A press on a recording's still that nothing above took plays it here, in the browser's own player. The rail takes
     * it (a VideoPlayer in the frame, and preventDefault), but a pull request opened over My Work has no rail, and there
     * the still did nothing. Looked at once the press has been everywhere it goes.
     */
    onMediaPress(event) {
      const frame = event.target?.closest?.('.md-video[data-video]');

      if (!frame || frame.classList.contains('md-video--inline') || event.target.closest('[data-fill]')) {
        return;
      }
      // Space would scroll the page, and nothing above plays on it.
      const space = event.type === 'keydown' && event.key === ' ';

      if (space) {
        event.preventDefault();
      }
      setTimeout(() => {
        if ((space || !event.defaultPrevented) && frame.isConnected && !frame.classList.contains('md-video--inline')) {
          this.playHere(frame);
        }
      }, 0);
    },

    onMediaKey(event) {
      if ((event.key === 'Enter' || event.key === ' ') && event.target?.matches?.('.md-video[data-video]')) {
        this.onMediaPress(event);
      }
    },

    /** The still made the player where it is: controls, inline on a phone, from the start and with sound. */
    playHere(frame) {
      const video = frame.querySelector(':scope > video');

      if (!video) {
        return;
      }
      frame.querySelector(':scope > .md-video__play')?.remove();
      frame.classList.add('md-video--inline');
      frame.removeAttribute('role');
      frame.removeAttribute('tabindex');
      frame.removeAttribute('title');
      video.controls = true;
      video.muted = false;
      video.src = frame.dataset.video;
      video.play().catch(() => { /* its own controls are there to press */ });
    },

    /**
     * Measured now and on every change of the clipped box's size: an image loading under the clamp, or a narrower
     * window, can make text that fitted overflow and the reverse.
     */
    observe() {
      this.unobserve();
      this.measure();
      if (typeof ResizeObserver !== 'undefined' && this.$refs.body) {
        this.resized = new ResizeObserver(() => this.measure());
        this.resized.observe(this.$refs.body);
      }
    },

    unobserve() {
      this.resized?.disconnect();
      this.resized = null;
    },

    /** Only while clipped: open, the box has no height to compare with, and the link stays as it was. */
    measure() {
      const el = this.$refs.body;

      if (!el || !(this.clamp || this.preview) || this.open) {
        return;
      }
      this.overflows = el.scrollHeight > el.clientHeight + 1;
    },

    toggle() {
      this.open = !this.open;
      this.$emit('update:open', this.open);
      if (!this.open) {
        this.$nextTick(() => this.measure());
      }
    },

    /** Keyboard focus never lands on hidden text: a link in the clipped part or under the fade opens the whole. */
    onFocusIn(event) {
      if (!this.clipped || !this.overflows) {
        return;
      }
      const at = event.target?.getBoundingClientRect?.();
      const box = this.$refs.body?.getBoundingClientRect?.();

      if (at && box && at.bottom > box.bottom - CLAMP_FADE) {
        this.open = true;
        this.$emit('update:open', true);
      }
    },
  },
};
</script>

<template>
  <!-- Clamped: the text, clipped until it is opened, and the one link that opens and shuts it. -->
  <div
    v-if="clamp"
    class="ui-rich-clamp"
  >
    <div
      :id="clampId"
      ref="body"
      class="ui-rich"
      :class="[classes, { 'ui-rich--clamped': clipped && overflows }]"
      :style="clipped ? { maxHeight: clamp } : undefined"
      @focusin="onFocusIn"
      @click="onMediaPress"
      @keydown="onMediaKey"
      @error.capture="onMediaError"
      v-html="html"
    />
    <UiButton
      v-if="overflows"
      variant="link"
      size="small"
      flush
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="clampId"
      data-testid="rich-text-clamp"
      @click.stop="toggle"
    >
      {{ open ? 'Show less' : clampLabel }}
    </UiButton>
  </div>
  <div
    v-else-if="preview"
    ref="body"
    class="ui-rich-preview"
    :class="{ 'ui-rich-preview--cut': overflows }"
    :style="{ maxHeight: preview }"
    inert
    v-html="html"
  />
  <component
    :is="inline ? 'span' : 'div'"
    v-else
    ref="body"
    class="ui-rich"
    :class="classes"
    @click="onMediaPress"
    @keydown="onMediaKey"
    @error.capture="onMediaError"
    v-html="html"
  />
</template>

<style lang="scss" scoped>
.ui-rich-clamp {
  display:        flex;
  flex-direction: column;
  align-items:    flex-start;
  gap:            var(--dev-space-2);
  min-width:      0;

  > .ui-rich { align-self: stretch; }

  // The link is a finger's height on a phone (UiButton's flush height).
  @media (max-width: 760px) {
    --ui-button-flush-h: 44px;
  }
}

.ui-rich-preview {
  min-width: 0;
  overflow:  hidden;
  color:     color-mix(in srgb, var(--body-text) 80%, var(--muted));

  &--cut { mask-image: linear-gradient(to bottom, currentColor calc(100% - 24px), transparent 100%); }
}

.ui-rich {
  font-size:     13px;
  line-height:   1.5;
  color:         var(--body-text);
  min-width:     0;
  max-width:     100%;
  overflow-wrap: anywhere;
  word-break:    break-word;

  // ── workspace design ── each size on its own line height (design/tokens.css): 12/16, 13/18 (the chat), 14/20 (a description).
  &--size-sm { font-size: var(--dev-font-sm); line-height: var(--dev-font-sm-lh); }
  &--size-md { font-size: var(--dev-font-md); line-height: var(--dev-font-md-lh); }
  &--size-lg { font-size: var(--dev-font-base); line-height: var(--dev-font-base-lh); }

  // A clamp's clip: hidden past its height, the last 24px fading to the ground, whatever color that is.
  &--clamped {
    overflow:   hidden;
    mask-image: linear-gradient(to bottom, currentColor calc(100% - 24px), transparent 100%);
  }

  &--mono {
    font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:   12px;
    white-space: pre-wrap;
  }

  &--inline {
    display:       inline;
    font-family:   var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:     12px;
    color:         var(--muted);
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    flex:          1 1 auto;
    min-width:     0;
  }

  &--ghost {
    position:       absolute;
    inset:          0;
    padding:        9px 11px 4px;
    font-size:      13px;
    font-family:    inherit;
    line-height:    1.45;
    white-space:    pre-wrap;
    overflow-wrap:  break-word;
    overflow:       hidden;
    color:          transparent;
    pointer-events: none;
    z-index:        1;
  }

  :deep(p) { margin: 0 0 var(--dev-space-2); }
  :deep(p:last-child) { margin-bottom: 0; }
  // Prose no wider than --dev-prose-max: on a wide screen a transcript's line ran to about 270
  // characters. Code, tables and diffs are not capped, and scroll sideways in their own box.
  :deep(p), :deep(li), :deep(blockquote), :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) { max-width: var(--dev-prose-max); }
  // Headings with a hierarchy: a description's "### Summary" drawn at body size and weight read as one
  // more paragraph, and the sections of a pull request template could not be told from their text.
  :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) {
    margin:      var(--dev-space-4) 0 var(--dev-space-2);
    font-weight: 600;
    line-height: 1.3;
  }
  // ── workspace design ── One heading map for every rendered markdown, the chat's and a pull request's, on
  // the type tokens rather than ems of whatever the body is (1.15em of 13 was 14.95px): h1 16/22, h2 15/20,
  // h3 to h5 14/20, h6 13/18. The chat demotes a message's headings two levels (chat.ts), so its `###`
  // arrives as h5, and is 14 here as a description's `###` (h3) is.
  // Rancher's global h6 is upper case, which in a message reads as shouting rather than as a heading.
  :deep(h1) { font-size: var(--dev-font-xl); line-height: var(--dev-font-xl-lh); }
  :deep(h2) { font-size: var(--dev-font-lg); line-height: var(--dev-font-lg-lh); padding-bottom: var(--dev-space-2); border-bottom: 1px solid var(--border); }
  :deep(h3), :deep(h4), :deep(h5) { font-size: var(--dev-font-base); line-height: var(--dev-font-base-lh); color: inherit; text-transform: none; }
  :deep(h6) { font-size: var(--dev-font-md); line-height: var(--dev-font-md-lh); color: inherit; text-transform: none; }
  :deep(:is(h1, h2, h3, h4, h5, h6):first-child) { margin-top: 0; }
  :deep(ul), :deep(ol) { margin: var(--dev-space-1) 0 var(--dev-space-2); padding-left: 22px; }
  :deep(li > :is(ul, ol)) { margin: var(--dev-space-1) 0 0; }
  :deep(li > p) { margin: var(--dev-space-1) 0 0; }
  :deep(li + li) { margin-top: var(--dev-space-1); }
  // ── A GitHub document (components/pr/md-html.mjs finishMd: a description, a comment, an issue) ── Its blocks a step
  // apart and its headings a size apart, as GitHub spaces them: 4px paragraphs ran a pull request template's sections
  // into one block, and its `### Summary` at 14px over 13px text read as one more line. The chat keeps its own map.
  :deep(.md-doc :is(p, ul, ol, dl, pre, table, blockquote, details)) { margin: 0 0 var(--dev-space-4); }
  :deep(.md-doc li > :is(ul, ol)) { margin: 0; }
  :deep(.md-doc li + li) { margin-top: var(--dev-space-1); }
  :deep(.md-doc :is(h1, h2, h3, h4, h5, h6)) { margin: var(--dev-space-5) 0 var(--dev-space-3); }
  :deep(.md-doc h1) { font-size: var(--dev-font-3xl); line-height: var(--dev-font-3xl-lh); padding-bottom: var(--dev-space-2); border-bottom: 1px solid var(--border); }
  :deep(.md-doc h2) { font-size: var(--dev-font-2xl); line-height: var(--dev-font-2xl-lh); }
  :deep(.md-doc h3) { font-size: var(--dev-font-xl); line-height: var(--dev-font-xl-lh); }
  :deep(.md-doc h4) { font-size: var(--dev-font-base); line-height: var(--dev-font-base-lh); }
  :deep(.md-doc :is(h5, h6)) { font-size: var(--dev-font-md); line-height: var(--dev-font-md-lh); }
  :deep(.md-doc h6) { color: var(--muted); }
  :deep(.md-doc hr) { margin: var(--dev-space-5) 0; border: 0; border-top: 1px solid var(--border); }
  :deep(.md-doc > :first-child) { margin-top: 0; }
  :deep(.md-doc > :last-child), :deep(.md-doc :is(li, blockquote, details, td, th, dd) > :last-child) { margin-bottom: 0; }
  // A task list's box takes its bullet's place, as on GitHub, where both were drawn. A description's boxes can be
  // pressed (pr-body.mjs numberTaskBoxes takes their `disabled` off).
  :deep(li.task-list-item) { list-style: none; }
  :deep(li.task-list-item > input[type='checkbox']),
  :deep(li.task-list-item > p:first-child > input[type='checkbox']:first-child) {
    margin:         0 var(--dev-space-2) 0 -20px;
    vertical-align: middle;
  }
  :deep(li.task-list-item input[type='checkbox']:not([disabled])) { cursor: pointer; }
  // A folded section (`<details>`) is closed until its summary is pressed, as on GitHub; a finger's reach on a phone.
  :deep(details > summary) { display: list-item; cursor: pointer; }
  :deep(details[open] > summary) { margin-bottom: var(--dev-space-2); }
  @media (max-width: 760px) {
    :deep(details > summary) { padding: var(--dev-space-3) 0; }
  }
  // GitHub's alerts (`> [!WARNING]`): a quote in the text's own color, its edge and its title in the kind's.
  :deep(.md-alert) { --md-alert: var(--status-info); color: inherit; border-left-color: var(--md-alert); }
  :deep(.md-alert--tip) { --md-alert: var(--status-done); }
  :deep(.md-alert--important) { --md-alert: var(--status-waiting, var(--status-info)); }
  :deep(.md-alert--warning) { --md-alert: var(--status-input); }
  :deep(.md-alert--caution) { --md-alert: var(--status-error); }
  :deep(.md-alert__title) { color: var(--md-alert); font-weight: 600; }
  :deep(.md-mention) { font-weight: 600; }
  :deep(kbd) {
    display:             inline-block;
    padding:             0 4px;
    border:              1px solid var(--border);
    border-bottom-width: 2px;
    border-radius:       var(--dev-r-xs);
    font-size:           11px;
    line-height:         16px;
  }
  // A conversation's text: the turn's width, its own leading, and paragraphs and lists further apart.
  &--transcript {
    &.ui-rich--size-sm { line-height: var(--dev-transcript-lh-sm); }
    &.ui-rich--size-md { line-height: var(--dev-transcript-lh-md); }
    &.ui-rich--size-lg { line-height: var(--dev-transcript-lh-lg); }

    :deep(p) { margin-bottom: var(--dev-space-3); }
    :deep(p:last-child) { margin-bottom: 0; }
    :deep(p), :deep(li), :deep(blockquote), :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) { max-width: none; }
    :deep(ul), :deep(ol) { margin: var(--dev-space-2) 0 var(--dev-space-3); }
  }
  :deep(blockquote) {
    margin:       var(--dev-space-2) 0;
    padding-left: var(--dev-space-3);
    border-left:  3px solid var(--border);
    color:        var(--muted);
  }
  // `copyable`: the box around a block takes the block's margin, so its copy control sits on the block's own corner.
  :deep(.ui-copy-block) {
    position:  relative;
    min-width: 0;
    max-width: 100%;
    margin:    var(--dev-space-2) 0;
  }
  :deep(.ui-copy-block[data-copy-block='quote']) { max-width: var(--dev-prose-max); }
  &--transcript :deep(.ui-copy-block[data-copy-block='quote']) { max-width: none; }
  :deep(.ui-copy-block > pre), :deep(.ui-copy-block > blockquote) { margin: 0; }
  // A quote's lines wrap short of the control rather than under it, and a one-line block is as tall as the control
  // (4px clear of the corner, 24 of glyph; on a phone 5 and 28), so it never reaches over the text below.
  :deep(.ui-copy-block > blockquote) { padding-right: 32px; }
  :deep(.ui-copy-block > pre), :deep(.ui-copy-block > blockquote) { box-sizing: border-box; min-height: 28px; }
  @media (max-width: 760px) {
    :deep(.ui-copy-block > pre), :deep(.ui-copy-block > blockquote) { min-height: 34px; }
  }
  :deep(.ui-copy-slot) { display: contents; }
  :deep(a) { color: var(--link); }
  // A GitHub document's link whose address was not safe to keep (md-html.mjs) is its text. Only there: the chat's own
  // links (chat-links.mjs `mc-chat__path`) have no address either, and are pressed.
  :deep(.md-doc a:not([href])) { color: inherit; }
  :deep(.mc-chat__table-wrap) {
    max-width:  100%;
    overflow-x: auto;
    margin:     var(--dev-space-2) 0;
  }
  :deep(table) {
    display:         block;
    max-width:       100%;
    overflow-x:      auto;
    border-collapse: collapse;
    margin:          0 0 var(--dev-space-2);
    font-size:       12px;
  }
  // In the line, as GitHub draws a picture: a badge stays in its sentence, and two `<img width="49%">` sit side by side.
  :deep(img) {
    display:        inline-block;
    vertical-align: middle;
    max-width:      100%;
    height:         auto;
    border-radius:  var(--dev-r-ctl);
  }
  :deep(:not(a) > img) { cursor: zoom-in; }
  :deep(video) {
    display:       block;
    max-width:     100%;
    max-height:    70vh;
    height:        auto;
    border-radius: var(--dev-r-ctl);
  }
  :deep(.md-video) {
    position:      relative;
    display:       inline-block;
    max-width:     100%;
    margin:        var(--dev-space-1) 0;
    border-radius: var(--dev-r-ctl);
    cursor:        pointer;
  }
  :deep(.md-video video) {
    pointer-events: none;
    max-height:     40vh;
  }
  :deep(.md-video__player) {
    display:   block;
    max-width: 100%;
  }
  :deep(.md-video__play) {
    position:      absolute;
    inset:         0;
    width:         56px;
    height:        56px;
    margin:        auto;
    border-radius: 50%;
    background:    color-mix(in srgb, var(--body-bg) 72%, transparent);
    box-shadow:    0 0 0 2px var(--body-text);
    transition:    transform 0.12s ease, background 0.12s ease;
  }
  :deep(.md-video__play)::after {
    content:      '';
    position:     absolute;
    top:          50%;
    left:         54%;
    transform:    translate(-50%, -50%);
    border-style: solid;
    border-width: 11px 0 11px 18px;
    border-color: transparent transparent transparent var(--body-text);
  }
  :deep(.md-video:hover .md-video__play),
  :deep(.md-video:focus-visible .md-video__play) {
    transform:  scale(1.08);
    background: color-mix(in srgb, var(--body-bg) 88%, transparent);
  }
  :deep(.md-video--inline) { cursor: auto; }
  :deep(.md-video--inline video) { pointer-events: auto; max-height: 70vh; }
  :deep(.md-video__fill) {
    position:      absolute;
    top:           6px;
    right:         6px;
    z-index:       1;
    display:       inline-flex;
    align-items:   center;
    height:        24px;
    min-height:    0;
    padding:       0 8px;
    // A button over a picture: its edge is a control's, 3:1 (WCAG 1.4.11), whatever frame is behind it.
    border:        1px solid var(--dev-control-border);
    border-radius: var(--dev-r-ctl);
    background:    color-mix(in srgb, var(--body-bg) 78%, transparent);
    color:         var(--body-text);
    font:          inherit;
    font-size:     12px;
    line-height:   1;
    cursor:        pointer;
  }
  :deep(.md-video__fill:hover),
  :deep(.md-video__fill:focus-visible) {
    background: var(--body-bg);
  }
  // An attachment this page cannot show (workspace-rail.ts mediaFallback): a way to it with its name, never an empty
  // frame or a bare address. A finger's height on a phone.
  :deep(.md-media-fallback) {
    display:         inline-flex;
    flex-wrap:       wrap;
    align-items:     center;
    gap:             2px var(--dev-space-2);
    box-sizing:      border-box;
    max-width:       100%;
    min-height:      32px;
    margin:          var(--dev-space-1) 0;
    padding:         var(--dev-space-1) var(--dev-space-3);
    border:          1px solid var(--border);
    border-radius:   var(--dev-r-ctl);
    background:      color-mix(in srgb, var(--body-text) 4%, transparent);
    text-decoration: none;
  }
  :deep(.md-media-fallback__label) {
    font-weight:     600;
    text-decoration: underline;
  }
  :deep(.md-media-fallback__name) {
    min-width:     0;
    color:         var(--muted);
    font-size:     12px;
    overflow-wrap: anywhere;
  }
  @media (max-width: 760px) {
    :deep(.md-media-fallback) { min-height: 44px; }
  }
  // A cell wraps between words and never inside one, so a table too wide for the box scrolls in its own box (above)
  // rather than squeezing a column to a letter a line.
  :deep(th), :deep(td) { border: 1px solid var(--border); padding: 4px 8px; text-align: left; overflow-wrap: normal; word-break: normal; }
  :deep(th) { background: color-mix(in srgb, var(--body-text) 6%, transparent); font-weight: 600; }
  :deep(pre) {
    box-sizing:    border-box;
    max-width:     100%;
    margin:        var(--dev-space-2) 0;
    padding:       var(--dev-space-2) var(--dev-space-3);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    var(--body-bg);
    overflow-x:    auto;
    font-size:     12px;
  }
  // Code in a line is part of the line wherever it is (a table cell, a heading, a summary). Rancher's own `code` is a
  // bordered inline-block with 5px of padding: it boxed every cell's code, and a long path could not wrap on a phone.
  :deep(code) {
    display:       inline;
    padding:       0 4px;
    border:        0;
    border-radius: var(--dev-r-xs);
    background:    color-mix(in srgb, var(--body-text) 8%, transparent);
    font-family:   var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:     12px;
  }
  // A block's code is the block's: no box of its own inside the pre's.
  :deep(pre code) {
    padding:       0;
    border-radius: 0;
    background:    none;
  }
  :deep(.mc-chat__path) {
    color:           var(--link);
    text-decoration: none;
    font-family:     var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:       12px;
    word-break:      break-all;
    cursor:          pointer;

    &:hover { text-decoration: underline; }
  }
  :deep(.mc-chat__media) {
    display:        inline-flex;
    align-items:    center;
    vertical-align: middle;
    margin:         0 4px 0 0;
    cursor:         pointer;
  }
  :deep(.mc-chat__thumb) {
    height:         1.4em;
    width:          auto;
    max-width:      6em;
    object-fit:     cover;
    border-radius:  var(--dev-r-xs);
    border:         1px solid var(--border);
    vertical-align: middle;
    background:     var(--body-bg);
    transition:     transform 0.12s ease;

    &:hover { transform: scale(1.6); position: relative; z-index: 2; }
  }
  :deep(.mc-chat__media--shot) { margin: 2px 6px 2px 0; }
  :deep(.mc-chat__media--shot .mc-chat__thumb) {
    height:     auto;
    max-height: 96px;
    max-width:  180px;

    &:hover { transform: none; border-color: var(--link); }
  }
  :deep(.mc-chat__chip) {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    height:          1.4em;
    min-width:       1.6em;
    padding:         0 4px;
    border-radius:   var(--dev-r-xs);
    border:          1px solid var(--border);
    background:      var(--body-bg);
    font-size:       10px;
    color:           var(--link);
  }
  :deep(.mc-chat__chip--missing) { color: var(--muted); text-decoration: line-through; }
  :deep(.mc-chat__paste) { margin: 4px 0; }
  :deep(.mc-chat__paste > summary) {
    cursor:        pointer;
    display:       inline-flex;
    align-items:   center;
    gap:           4px;
    padding:       1px 8px;
    border:        1px solid var(--border);
    border-radius: var(--dev-card-radius);
    background:    var(--body-bg);
    color:         var(--muted);
    font-size:     11px;
    user-select:   none;

    &:hover { color: var(--link); border-color: color-mix(in srgb, var(--link) 40%, var(--border)); }
  }
  :deep(.mc-chat__paste[open] > summary) { margin-bottom: 2px; }
  :deep(.mc-chat__paste > pre) {
    margin:        0;
    padding:       6px 8px;
    font-size:     11px;
    background:    var(--body-bg);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    white-space:   pre-wrap;
    word-break:    break-word;
    max-height:    320px;
    overflow:      auto;
  }
  :deep(.mc-chat__ln) {
    display:      block;
    padding-left: 1.4em;
    text-indent:  -1.4em;
  }
  :deep(.mc-chat__cmd) {
    padding:        1px 0;
    border-radius:  var(--dev-r-xs);
    background:     color-mix(in srgb, var(--success) 22%, transparent);
    box-shadow:     0 1px 0 color-mix(in srgb, var(--success) 55%, transparent);
    color:          transparent;
    cursor:         pointer;
    pointer-events: auto;

    &:hover { background: color-mix(in srgb, var(--success) 38%, transparent); }
  }
  :deep(.mc-chat__draft-img) {
    position: relative;

    img {
      position:      absolute;
      left:          0.05em;
      top:           50%;
      width:         1.5em;
      height:        1.3em;
      transform:     translateY(-50%);
      object-fit:    cover;
      border-radius: var(--dev-r-xs);
      box-shadow:    0 0 0 1px var(--border);
      // The one thing on the layer a press lands on: it opens the picture large (the composer's viewer).
      cursor:         zoom-in;
      pointer-events: auto;
    }
  }
}
</style>
