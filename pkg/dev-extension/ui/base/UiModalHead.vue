<script>
// ── workspace design (2026-11-27) ── What a view inside a dialog says in the dialog's own header.
//
// A view (the pull request, the change) is drawn inside a dialog its host opens, and only the view knows
// its subject and its decisions. It used to repeat them in a card of its own under a generic title
// ("Pull request", then the real title again in a card). This draws nothing where it stands: it hands
// its slots to the dialog round it (UiModal provides `devModalHead`), which draws `title` in place of its
// title, `subtitle` beside it, `head` before its close button, and `footer` in its pinned footer while
// `footer` is true. Outside a dialog it draws nothing at all.
export default {
  name: 'UiModalHead',

  inject: { devModalHead: { default: null } },

  props: {
    /** The dialog's accessible name while this holds its header, e.g. "Pull request #19204: <title>". */
    label: {
      type:    String,
      default: '',
    },
    /** Whether the `footer` slot is in use now (a phone's pinned decisions): the dialog draws its footer only then. */
    footer: {
      type:    Boolean,
      default: false,
    },
    /** A toolbar's dialog: its close is 28 (`--dev-control-sm`), the height of every other control in it. */
    compact: {
      type:    Boolean,
      default: false,
    },
  },

  mounted() {
    this.devModalHead?.claim(this.$.uid, this.$slots, this.$props);
  },

  beforeUnmount() {
    this.devModalHead?.release(this.$.uid);
  },

  render() {
    return null;
  },
};
</script>
