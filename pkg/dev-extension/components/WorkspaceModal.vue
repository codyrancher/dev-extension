<script>
// A workspace over the page you are on (nextup-workspace-modal.md §1): the workspace page's own component,
// WorkspaceDetail and its rail, in a `page` modal, opened at one of its items by a link (`{ open, focus }`, the
// shape workspaceRoute takes). It is a host, not a second version of the page: anything can open a workspace this
// way. With no workspace and a pull request (a decision on a PR made outside Dev, §2.1 rule 3) it holds the
// workspace page's PR view, WorkspacePr, on that PR instead.
//
// The URL never changes: the modal keeps one history entry at the same address, and one more for each dialog opened
// inside it (its pull request, a conversation), whoever opened that, so Back closes one layer at a time, as
// Escape does (components/layers.ts); a layer closed by Escape or × takes its entry away again, so none are left. A
// route change (Open the full page, a link inside that navigates) closes it.
import { defineAsyncComponent, h } from 'vue';
import { UiButton, UiModal, UiText } from '../ui';
import { workspaceRoute } from '../home/run-action';
import { modalStack } from './modal-stack';
import {
  historyEntryBack, historyEntryForward, historyEntryOwner, historyEntryState, historyEntryWhenStill,
} from '../history-entry.mjs';
import PrViewLoading from './pr/PrViewLoading.vue';
import { prTabs, focusTab } from './pr/pr-view.mjs';

/** The workspace dialogs up, by the token their entries carry: one's entry left under the phone's nav is stepped off. */
const held = new Set();

const WorkspaceDetail = defineAsyncComponent(() => import('../pages/WorkspaceDetail.vue'));
/** Until its code is here, the pull request view's own loading picture, on the tab the link names (PrViewLoading). */
const PrStandIn = (props, { attrs }) => h(PrViewLoading, {
  part: 'all', tabs: prTabs(), tab: focusTab(attrs.focus), number: Number(attrs.pr) || 0, inset: true,
});
const WorkspacePr = defineAsyncComponent({ loader: () => import('./WorkspacePr.vue'), loadingComponent: PrStandIn, delay: 0 });

export default {
  name: 'WorkspaceModal',

  components: {
    UiButton, UiModal, UiText, WorkspaceDetail, WorkspacePr,
  },

  props: {
    /** The workspace, by name. Empty with `pr` for a pull request that has no workspace. */
    name: {
      type:    String,
      default: '',
    },
    /** Where in it to open: `{ open, focus }` (workspace-link.mjs), or null for the workspace as it is. */
    link: {
      type:    Object,
      default: null,
    },
    /** A pull request with no workspace, `{ repo, number }`: its PR view, at `link.focus`. */
    pr: {
      type:    Object,
      default: null,
    },
    /** What it is about, for the dialog's name ("<title>, workspace"). */
    title: {
      type:    String,
      default: '',
    },
    /** Its page on GitHub, for the phone's ⋯. */
    url: {
      type:    String,
      default: '',
    },
  },

  emits: ['close'],

  data() {
    return {
      token: `ws-${ Math.random().toString(36).slice(2, 10) }`, popped: false, routed: false, goTo: null, modalStack,
      /**
       * Layers inside with an entry of their own; Backs taken for one already closing; our own Backs to ignore; asks up
       * on the entry of the layer under them (`sharing`, below).
       */
      layers: 0, closingByBack: 0, consuming: 0, sharing: 0, entry: false, gone: false,
      /** The rail's own title (its h1), once drawn: the dialog's name, "<title>, workspace" (§1.3). */
      railTitle: '',
    };
  },

  computed: {
    label() {
      // A pull request with no workspace: its view's own header names the dialog once drawn (UiModalHead's label).
      if (!this.name && this.pr) {
        return this.title || `${ this.pr.repo }#${ this.pr.number }`;
      }

      return `${ this.railTitle || this.title || this.name || 'Workspace' }, workspace`;
    },

    heading() {
      return this.name || (this.pr ? `${ this.pr.repo }#${ this.pr.number }` : '');
    },

    /** The phone's ⋯: the full page, and GitHub. */
    menu() {
      return [
        ...(this.name ? [{ id: 'full-page', label: 'Open the full page' }] : []),
        ...(this.url ? [{
          id: 'github', label: 'Open on GitHub', href: this.url, external: true,
        }] : []),
      ];
    },

    prWorkspace() {
      return { name: '', repo: this.pr?.repo || '' };
    },
  },

  watch: {
    /**
     * A dialog opened inside gets an entry of its own, so Back closes it before the modal; one closed by Escape or ×
     * takes its entry away again (one Back, ignored when it lands), and one Back closed is already off the stack.
     *
     * One opened in answer to a Back that was to close the layer under it (its host kept that one and asked: "Discard
     * what you typed?") takes the entry that Back left, by going forward onto it, rather than pushing one: a push after
     * the browser's Back, before the next press, makes Chrome skip every entry of the page on Back, so the next Back
     * would leave Workbench (dialog-history.mjs). It shares that entry with the layer under it (`sharing`) and is not
     * one of `layers`. When Back closes it (Keep editing), the layer under it takes the entry back the same way, so the
     * next Back asks again rather than closing the modal and everything typed in it; closed any other way (Discard, its
     * ×), the entry was never left. A Back answered by an ask closes nothing else: its other Escapes, if it sent more
     * than one, went to the layer that asked.
     */
    'modalStack.inPage'(now, was) {
      for (let n = was; n < now; n++) {
        if (this.closingByBack > 0) {
          this.closingByBack = 0;
          this.sharing += 1;
          try {
            historyEntryForward();
          } catch (e) {
            // Escape still closes it.
          }
          continue;
        }
        this.layers += 1;
        try {
          window.history.pushState({ ...historyEntryState(window.history.state, 'workspaceModal', this.token), workspaceLayer: this.layers }, '');
        } catch (e) {
          // Escape still closes it.
        }
      }
      for (let n = now; n < was; n++) {
        const byBack = this.closingByBack > 0;

        if (this.sharing > 0) {
          this.sharing -= 1;
          if (byBack) {
            this.closingByBack = 0;
            try {
              historyEntryForward();
            } catch (e) {
              // Without it, the next Back closes the modal, as before.
            }
          }
          continue;
        }
        this.layers = Math.max(0, this.layers - 1);
        if (byBack) {
          this.closingByBack -= 1;
        } else if (window.history.state?.workspaceModal === this.token && Number(window.history.state?.workspaceLayer || 0) > this.layers && historyEntryBack()) {
          this.consuming += 1;
        }
      }
    },

    // Any route change closes it: the page it went to is where the person is now.
    '$route.fullPath'() {
      this.routed = true;
      this.$emit('close', 'route');
    },
  },

  mounted() {
    held.add(this.token);
    historyEntryOwner('workspaceModal', (token) => held.has(token));
    // One history entry, the same URL: Back (a phone's back gesture) closes this and stays on the page. Its layer is 0
    // whatever the entry under it says: a reload with a dialog up stays on that dialog's entry, `workspaceLayer: 1`.
    // Once the Backs on their way have landed, or they would take this entry and close it as it opens.
    historyEntryWhenStill(() => {
      if (this.gone) {
        return;
      }
      try {
        window.history.pushState({ ...historyEntryState(window.history.state, 'workspaceModal', this.token), workspaceLayer: 0 }, '');
        this.entry = true;
      } catch (e) {
        // A browser that will not take the entry still has × and Escape.
      }
    });
    window.addEventListener('popstate', this.onPop);
    this.watchTitle();
  },

  beforeUnmount() {
    this.gone = true;
    held.delete(this.token);
    clearInterval(this.titleTimer);
    window.removeEventListener('popstate', this.onPop);
    // Closed by × or Escape: take the entry away again, so none pile up. Not after a route change, which it would undo.
    if (this.entry && !this.popped && !this.routed && window.history.state?.workspaceModal === this.token) {
      historyEntryBack();
    }
    const route = this.goTo;
    const router = this.$router;

    // The full page once the entry is gone, so it is the next entry rather than a replaced one.
    if (route) {
      setTimeout(() => router.push(route), 60);
    }
  },

  methods: {
    onPop() {
      const state = window.history.state || {};

      // Its entry is not pushed yet: this pop is a Back that was on its way when it opened.
      if (!this.entry) {
        return;
      }

      // Our own Back, taking away the entry of a layer that Escape or × closed.
      if (this.consuming > 0) {
        this.consuming -= 1;

        return;
      }
      if (state.workspaceModal !== this.token) {
        this.popped = true;
        this.$emit('close', 'back');

        return;
      }
      // Back over a layer's entry: the top layer closes, as Escape would close it.
      const left = Number(state.workspaceLayer || 0);

      if (left < this.layers) {
        this.closingByBack += this.layers - left;
        for (let n = left; n < this.layers; n++) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        }
      }
    },

    /** The rail's h1, once it is drawn, names the dialog; read again while the modal is open, as the title loads late. */
    watchTitle() {
      const read = () => {
        const panel = document.querySelector(`[data-testid="workspace-modal"] [role="dialog"]`);
        const h1 = panel?.querySelector?.('h1');
        const text = String(h1?.textContent || '').replace(/\s+/g, ' ').trim();

        if (text && text !== this.railTitle) {
          this.railTitle = text;
        }
      };

      this.titleTimer = setInterval(read, 500);
      read();
    },

    close(why) {
      this.$emit('close', why || 'button');
    },

    /** The workspace's page, on the same item: the modal closes, then the page opens. */
    fullPage() {
      this.goTo = workspaceRoute(this.name, this.link?.open ? this.link : undefined);
      this.$emit('close', 'full-page');
    },

    onMenu(id) {
      if (id === 'full-page') {
        this.fullPage();
      }
    },
  },
};
</script>

<template>
  <UiModal
    size="page"
    :title="label"
    sheet-header
    back-label="Back to Next up"
    :menu="menu"
    testid="workspace-modal"
    :history-entry="false"
    @close="close"
    @menu="onMenu"
  >
    <!-- A workspace's name. A pull request's view brings its own title and state badge (its UiModalHead), which a title here would hide. -->
    <template
      v-if="name"
      #title
    >
      <UiText
        size="sm"
        tone="muted"
        truncate
        data-testid="workspace-modal-name"
      >
        {{ heading }}
      </UiText>
    </template>
    <template
      v-if="name"
      #head
    >
      <UiButton
        variant="link"
        size="small"
        flush
        data-testid="workspace-modal-full-page"
        @click="fullPage"
      >
        Open the full page
      </UiButton>
    </template>
    <!-- Keyed, as the router keys the page: one workspace's page never becomes another's while it is open. -->
    <WorkspaceDetail
      v-if="name"
      :key="name"
      :name="name"
      :link="link"
      embedded
      @deleted="close('deleted')"
    />
    <WorkspacePr
      v-else-if="pr"
      :workspace="prWorkspace"
      :pr="pr.number"
      :issue="0"
      :focus="link && link.focus ? link.focus : ''"
    />
  </UiModal>
</template>
