<script>
// Trusted HTML / rendered markdown container with shared prose, inline, monospace, or ghost-overlay styling.
export default {
  name: 'UiRichText',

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

    /** Optional max height (e.g. '115px') to clip preview content. */
    maxHeight: {
      type:    String,
      default: '',
    },

    /** Soft bottom fade when clipped with maxHeight. */
    fade: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <component
    :is="inline ? 'span' : 'div'"
    class="ui-rich"
    :class="[
      `ui-rich--size-${ size }`,
      {
        'ui-rich--mono':    mono,
        'ui-rich--inline':  inline,
        'ui-rich--ghost':   ghost,
        'ui-rich--clipped': !!maxHeight,
        'ui-rich--fade':    fade && !!maxHeight,
      },
    ]"
    :style="maxHeight ? { maxHeight } : undefined"
    v-html="html"
  />
</template>

<style lang="scss" scoped>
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

  &--clipped {
    overflow: hidden;
  }

  &--fade {
    mask-image: linear-gradient(to bottom, currentColor 72%, transparent 100%);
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
  :deep(blockquote) {
    margin:       var(--dev-space-2) 0;
    padding-left: var(--dev-space-3);
    border-left:  3px solid var(--border);
    color:        var(--muted);
  }
  :deep(a) { color: var(--link); }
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
  :deep(img) {
    display:       block;
    max-width:     100%;
    height:        auto;
    border-radius: var(--dev-r-ctl);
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
  :deep(th), :deep(td) { border: 1px solid var(--border); padding: 4px 8px; text-align: left; }
  :deep(th) { background: color-mix(in srgb, var(--body-text) 6%, transparent); font-weight: 600; }
  :deep(pre) {
    margin:        var(--dev-space-2) 0;
    padding:       var(--dev-space-2) var(--dev-space-3);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    var(--body-bg);
    overflow-x:    auto;
    font-size:     12px;
  }
  :deep(code) {
    font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:   12px;
  }
  :deep(p code), :deep(li code) {
    background:    color-mix(in srgb, var(--body-text) 8%, transparent);
    padding:       0 4px;
    border-radius: var(--dev-r-xs);
  }
  :deep(pre code) {
    background: none;
    padding:    0;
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
    }
  }
}
</style>
