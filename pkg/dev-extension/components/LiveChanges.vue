<script>
// The drawer's Live tab, its Changes view (docs/live-dev/plan.md §11, "Phase 4"): what the experiment's branch has
// changed since it left origin/main, committed or not, drawn with the pull request tab's diff components the way the
// Review tab draws a workspace's changes. Read in the workspace's own pod (live-tab.ts, the Review tab's road).
//
// Read when it is looked at and when the build moves, never on a beat: `active` is the tab being seen (the drawer
// open on it, the browser tab visible), and `stamp` moves with each compile the slot reports (live-panel.mjs
// liveStamp), which a save makes. A stamp that moved while nobody looked is read when somebody does.
import CodeView from './code/CodeView.vue';
import { fromDiffRows } from './code/rows';
import { parseHunks, highlightRows, hl } from './pr/diff';
import { readLiveChanges } from '../live-tab';
import { liveShipOnly } from '../live-panel.mjs';

/** Past this many rows in all, files start folded: the drawer is a few hundred pixels, and the list is the way in. */
const FOLD_ROWS = 600;

export default {
  name: 'LiveChanges',

  components: { CodeView },

  props: {
    workspace: {
      type:    String,
      default: '',
    },
    /** What the slot last said about its build; a new one is a reason to read again. */
    stamp: {
      type:    String,
      default: '',
    },
    /** Whether anybody can see this now. */
    active: {
      type:    Boolean,
      default: false,
    },
  },

  data() {
    return {
      read:     null,
      loading:  false,
      error:    '',
      /** The workspace and stamp the drawn changes were read at. */
      readAt:   '',
      folded:   {},
    };
  },

  computed: {
    want() {
      return this.workspace ? `${ this.workspace }|${ this.stamp }` : '';
    },

    files() {
      return this.read?.files || [];
    },

    views() {
      let rows = 0;

      return this.files.map((file) => {
        const diffRows = parseHunks(file.patch).flatMap((h) => h.rows);

        highlightRows(file.path, diffRows);
        rows += diffRows.length;

        return {
          file,
          code:  fromDiffRows(diffRows).map((row, n) => ({ ...row, html: diffRows[n].type === 'hunk' ? undefined : hl(diffRows[n]) })),
          large: rows > FOLD_ROWS,
        };
      });
    },

    totals() {
      return {
        additions: this.files.reduce((t, f) => t + f.additions, 0),
        deletions: this.files.reduce((t, f) => t + f.deletions, 0),
      };
    },

    /** The changed files a live tab never runs: a banner says they wait for Ship. */
    shipOnly() {
      return liveShipOnly([...this.files.map((f) => f.path), ...(this.read?.generated || [])]);
    },
  },

  watch: {
    want() {
      this.maybeRead();
    },

    active: {
      immediate: true,
      handler() {
        this.maybeRead();
      },
    },
  },

  methods: {
    maybeRead(force = false) {
      if (!this.active || !this.want || this.loading || (!force && this.want === this.readAt)) {
        return;
      }
      this.readNow();
    },

    async readNow() {
      const want = this.want;

      this.loading = true;
      this.error = '';
      try {
        this.read = await readLiveChanges(this.workspace);
        this.readAt = want;
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.loading = false;
      }
      // A build that landed while this read was out is read once more, now that nothing else is.
      if (this.want !== want) {
        this.maybeRead();
      }
    },

    isFolded(view) {
      return view.file.path in this.folded ? this.folded[view.file.path] : view.large;
    },

    toggle(view) {
      this.folded = { ...this.folded, [view.file.path]: !this.isFolded(view) };
    },

    tone(file) {
      return file.status === 'added' ? 'added' : file.status === 'removed' ? 'removed' : 'changed';
    },
  },
};
</script>

<template>
  <div
    class="live-changes"
    data-testid="live-changes"
  >
    <div class="live-changes__head">
      <span
        v-if="read && !read.missing"
        class="live-changes__summary"
        data-testid="live-changes-summary"
      >
        <b>{{ read.branch || 'the branch' }}</b>
        · {{ read.ahead }} ahead of origin/main<template v-if="read.behind"> · main moved {{ read.behind }} since</template>
        · {{ files.length }} file{{ files.length === 1 ? '' : 's' }}
        <span class="live-changes__add">+{{ totals.additions }}</span>
        <span class="live-changes__del">−{{ totals.deletions }}</span>
      </span>
      <span
        v-else-if="loading"
        class="live-changes__note"
      >Reading the checkout…</span>
      <button
        type="button"
        class="live-changes__refresh"
        :disabled="loading || !workspace"
        title="Read the checkout again"
        @click="maybeRead(true)"
      >
        <i class="icon icon-refresh" />
      </button>
    </div>
    <p
      v-if="error"
      class="live-changes__error"
      role="alert"
    >
      {{ error }}
    </p>
    <p
      v-else-if="read && read.missing"
      class="live-changes__note"
    >
      {{ read.missing }}
    </p>
    <p
      v-if="shipOnly.length"
      class="live-changes__ship-only"
      data-testid="live-changes-ship-only"
    >
      {{ shipOnly.length }} of these change only when shipped (services, seeds and their generated files): a live tab
      runs none of them. {{ shipOnly.slice(0, 4).join(', ') }}{{ shipOnly.length > 4 ? ', …' : '' }}
    </p>
    <p
      v-if="read && read.generated.length"
      class="live-changes__note"
    >
      Generated, not drawn: {{ read.generated.join(', ') }}
    </p>
    <p
      v-if="read && read.truncated"
      class="live-changes__note"
    >
      The diff is longer than the tab draws; the files past the cut are left out.
    </p>
    <p
      v-if="read && !read.missing && !files.length && !loading"
      class="live-changes__note"
    >
      Nothing has changed on {{ read.branch || 'the branch' }} since it left origin/main.
    </p>
    <div
      v-for="v in views"
      :key="v.file.path"
      class="live-changes__file"
      :data-path="v.file.path"
    >
      <button
        type="button"
        class="live-changes__file-head"
        @click="toggle(v)"
      >
        <span class="live-changes__chevron">{{ isFolded(v) ? '▸' : '▾' }}</span>
        <span class="live-changes__path">{{ v.file.path }}</span>
        <span
          class="live-changes__status"
          :class="`live-changes__status--${ tone(v.file) }`"
        >{{ v.file.status }}</span>
        <span class="live-changes__add">+{{ v.file.additions }}</span>
        <span class="live-changes__del">−{{ v.file.deletions }}</span>
      </button>
      <template v-if="!isFolded(v)">
        <CodeView
          v-if="v.file.patch"
          :rows="v.code"
        />
        <p
          v-else
          class="live-changes__note"
        >
          {{ v.file.binary ? 'Binary file.' : 'No diff to show.' }}
        </p>
      </template>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.live-changes {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-2);
  min-width:      0;

  &__head {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-3);
    font-size:   12px;
    color:       var(--body-text);
  }

  &__summary { flex: 1 1 auto; min-width: 0; }

  // Rancher's global button rule sets a 40px line-height; these are icon buttons in a 12px row.
  &__refresh {
    flex:          0 0 auto;
    margin-left:   auto;
    height:        24px;
    min-height:    0;
    padding:       0 var(--dev-space-2);
    line-height:   1.4;
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    transparent;
    color:         var(--body-text);
    cursor:        pointer;

    &:disabled { opacity: 0.55; cursor: default; }
  }

  &__note,
  &__error,
  &__ship-only {
    margin:        0;
    font-size:     12px;
    line-height:   1.4;
    color:         var(--muted);
    overflow-wrap: anywhere;
  }

  &__error { color: var(--error); }

  &__ship-only {
    padding:       var(--dev-space-2) var(--dev-space-3);
    border-left:   3px solid var(--warning);
    background:    var(--box-bg, transparent);
    color:         var(--body-text);
  }

  &__file {
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    overflow:      hidden;
  }

  &__file-head {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
    width:       100%;
    box-sizing:  border-box;
    min-height:  0;
    padding:     var(--dev-space-1) var(--dev-space-3);
    line-height: 1.4;
    border:      0;
    background:  var(--sortable-table-header-bg, var(--body-bg));
    color:       var(--body-text);
    font-size:   12px;
    text-align:  left;
    cursor:      pointer;
  }

  &__chevron { flex: 0 0 auto; width: 10px; }

  &__path {
    flex:          1 1 auto;
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    font-family:   monospace;
  }

  &__status {
    flex:      0 0 auto;
    font-size: 11px;
    color:     var(--muted);

    &--added { color: var(--success); }
    &--removed { color: var(--error); }
  }

  &__add { color: var(--success); }
  &__del { color: var(--error); }
}
</style>
