<script>
// Recent workspaces: the ones you were last in, most recent first, one press away. What Dev opening
// straight into your last workspace used to give, kept on the page that Dev opens on now.
import {
  Row, UiIcon, UiText, UiLink, UiNoticeRow, UiItemCard, UiSplitButton,
} from '../../../ui';
import { readKept, writeKept } from '../../../page-memory.mjs';
import { onPrefs, readPrefs } from '../../../prefs';
import { emptySentence, workspaceItemName } from '../../../first-run-copy.mjs';
import WorkList from '../WorkList.vue';
import { home } from '../../../home/home-data';
import { workspaceRoute } from '../../../home/run-action';
import { knownStatus, statusLine } from '../../../workspace-status';
import { listSharedWorkspaces, markWorkspaceSeen } from '../../../api';
import { agoWords as ago } from '../../../time-format.mjs';

const PINNED_KEY = 'pinned-workspaces';

function readLocalPins() {
  try {
    const parsed = JSON.parse(readKept(PINNED_KEY) || '[]');

    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeLocalPins(list) {
  try {
    writeKept(PINNED_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

export default {
  name: 'HomeWorkspacesWidget',

  components: {
    Row, UiIcon, UiText, UiLink, UiNoticeRow, UiItemCard, UiSplitButton, WorkList,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  data() {
    return {
      sharedWorkspaces: [],
      sharedLoaded:     false,
      pinned:           readLocalPins(),
      serverPins:       false,
    };
  },

  computed: {
    config() {
      return this.widget.config;
    },

    homePrefs() {
      return home.prefs;
    },

    /** Pinned workspaces first, then most recently opened (own + shared workspaces mixed by last seen, then newest). */
    rows() {
      const seen = home.prefs?.seen || {};
      const pinnedSet = new Set(this.pinned);
      const ownNames = new Set((home.workspaces || []).map((w) => w.name));
      const own = (home.workspaces || []).map((w) => ({
        ...w,
        key:          w.name,
        pinned:       pinnedSet.has(w.name),
        openedAt:     seen[w.name] || 0,
        label:        workspaceItemName(w),
        shared:       false,
        ownerContext: '',
      }));
      const shared = (this.sharedWorkspaces || [])
        .filter((w) => w && !ownNames.has(w.name))
        .map((w) => {
          const ownerDisplay = String(w.ownerDisplayName || w.owner || '').trim();

          return {
            ...w,
            key:          w.name,
            pinned:       pinnedSet.has(w.name),
            openedAt:     seen[w.name] || 0,
            label:        workspaceItemName(w),
            shared:       true,
            ownerContext: ownerDisplay ? `${ ownerDisplay }'s` : '',
          };
        });

      return [...own, ...shared]
        .filter((w) => this.config.includeStopped || w.state !== 'stopped')
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.openedAt - a.openedAt || String(b.createdAt).localeCompare(String(a.createdAt)));
    },

    /** Until both lists are read: what one holds is drawn meanwhile, and nothing is said to be empty. */
    loading() {
      return !home.workspacesLoaded || !this.sharedLoaded;
    },

    count() {
      return this.loading ? null : this.rows.length;
    },

    /** What a workspace is and what makes one, when there is none (onboarding P4, R10). */
    emptySentence() {
      return emptySentence(this.widget);
    },
  },

  watch: {
    homePrefs(prefs) {
      this.applyPrefsPins(prefs);
    },

    count: {
      immediate: true,
      handler(count) {
        if (count !== null) {
          home.counts = { ...home.counts, [this.widget.id]: count };
        }
      },
    },
  },

  mounted() {
    this.applyPrefsPins(home.prefs);
    this.stopPrefs = onPrefs((prefs) => this.applyPrefsPins(prefs));
    readPrefs().then((prefs) => this.applyPrefsPins(prefs)).catch(() => {});
    this.onStorage = (ev) => {
      if (!ev || !ev.key || ev.key.includes(PINNED_KEY)) {
        if (!this.serverPins) {
          this.pinned = readLocalPins();
        }
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', this.onStorage);
    }
    listSharedWorkspaces().then((list) => {
      this.sharedWorkspaces = Array.isArray(list) ? list : [];
    }).catch(() => {
      this.sharedWorkspaces = [];
    }).finally(() => {
      this.sharedLoaded = true;
    });
  },

  beforeUnmount() {
    this.stopPrefs?.();
    if (typeof window !== 'undefined' && this.onStorage) {
      window.removeEventListener('storage', this.onStorage);
    }
  },

  methods: {
    applyPrefsPins(prefs) {
      if (!Array.isArray(prefs?.pinnedWorkspaces)) {
        return;
      }
      if (prefs.pinnedWorkspaces.length > 0) {
        this.serverPins = true;
        this.pinned = [...prefs.pinnedWorkspaces];
        writeLocalPins(this.pinned);
      } else if (this.serverPins) {
        this.pinned = [];
        writeLocalPins([]);
      }
    },

    route(name) {
      return workspaceRoute(name);
    },

    openRow(row) {
      if (row.shared && row.seen === false) {
        row.seen = true;
        markWorkspaceSeen(row.name).catch(() => {});
      }
      this.$router.push(this.route(row.name));
    },

    stage(name) {
      const status = knownStatus(name);

      return status ? statusLine(status) : '';
    },

    opened(row) {
      return row.openedAt ? `opened ${ ago(new Date(row.openedAt).toISOString()) }` : `made ${ ago(row.createdAt) }`;
    },
  },
};
</script>

<template>
  <WorkList
    :rows="rows"
    :limit="config.rows"
    :loading="loading"
    :label="widget.title"
  >
    <template #default="{ row }">
      <!--
        The same row as every work list (desktop.md §3). A workspace is the place itself, so its title goes
        to its page: there is no decision source over My Work for "a workspace".
      -->
      <UiItemCard tone="working">
        <template #title>
          <Row
            gap="1"
            align="center"
          >
            <UiIcon
              v-if="row.pinned"
              name="icon-pin"
              size="xs"
              tone="accent"
              label="Pinned"
            />
            <UiLink
              :to="route(row.name)"
              :aria-describedby="`workspace-facts-${ row.name }`"
            >
              {{ row.label }}
            </UiLink>
          </Row>
          <!-- At rest only the title and the action (2026-11-27); the facts are the title's description. -->
          <UiText
            :id="`workspace-facts-${ row.name }`"
            sr-only
          >
            {{ [config.showStage ? stage(row.name) : '', row.takenOut ? 'not made' : row.state && row.state !== 'running' ? row.state : '', opened(row)].filter(Boolean).join(' · ') }}
          </UiText>
        </template>
        <template
          v-if="row.ownerContext"
          #context
        >
          <UiText
            size="xs"
            tone="muted"
            :data-testid="`home-workspace-owner-${ row.name }`"
          >
            {{ row.ownerContext }}
          </UiText>
        </template>
        <template #footer>
          <UiSplitButton
            block
            variant="secondary"
            :options="[{ id: 'open', label: 'Open' }]"
            value="open"
            :label="`Open ${ row.label }`"
            @pick="openRow(row)"
          >
            Open
          </UiSplitButton>
        </template>
      </UiItemCard>
    </template>
    <template #empty>
      <!-- Day one (onboarding P4, R10): what a workspace is and what makes one, muted, with nothing to press. -->
      <UiNoticeRow
        as="div"
        tone="muted"
        quiet-message
        :message="emptySentence"
        data-testid="home-workspaces-empty"
      />
    </template>
  </WorkList>
</template>
