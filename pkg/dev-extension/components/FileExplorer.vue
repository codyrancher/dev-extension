<script>
import { listPodEntries } from '../pod';
import { agentPod } from '../agent';
import { devApi } from '../reviews';
import { installState } from '../install-state';
import {
  isWalkable, shared, childPath, parentPath, crumbs, humanSize,
} from '../fs-listing.mjs';
import PodFileViewer from './PodFileViewer';
import {
  Box, Row, Stack, UiBadge, UiButton, UiChip, UiCode, UiIcon, UiIconButton, UiTable, UiText,
} from '../ui';

const FS_HEADERS = [
  { name: 'name', label: 'Name', value: 'name', sort: ['name'] },
  { name: 'size', label: 'Size', value: 'size', align: 'right', sort: ['size'] },
  { name: 'mtime', label: 'Modified', value: 'mtime', sort: ['mtime'] },
  { name: 'inode', label: 'Inode', value: 'inode', sort: ['inode'] },
];

/**
 * The disk, as it actually is.
 *
 * Nothing in here is composed for the page: every row is one entry of one real directory, read
 * with `find -printf` in a pod that has the node's own hostPath mounted, and the places worth
 * starting from are shortcuts to real paths rather than a tree of headings with directories
 * hung underneath them. Walk out of `/workspaces` into `/etc` and it keeps working, because
 * there is no model of "the interesting part" to walk out of.
 *
 * What it is for is the two kinds of sharing this node runs on, neither of which a list of
 * names can show:
 *
 *   - a SYMLINK, drawn with its target - `bin/gh -> /workspaces/.shared/tools/gh-2.76.1` - so
 *     the one install behind seven workspaces is visible as one install, and a link that
 *     resolves to nothing says so instead of looking like a file;
 *   - a HARDLINK, drawn as the number of names a file has. The daily sweep collapses identical
 *     files across workspaces into one inode, and after it runs the only evidence is a link
 *     count. It is shown for regular files alone: every directory has one above 1 and it means
 *     something else entirely there.
 *
 * There are no shortcuts and no favourites. There were - a row of buttons for the places worth
 * starting from - and they were the wrong idea twice over: a button is a claim about which part
 * of a filesystem matters, and the row sat above a viewport that was showing the real thing
 * anyway. Everything they pointed at is under the root and two clicks away, including the
 * dot-directories, which this lists like any other entry. Back, up, refresh and the breadcrumb
 * stay, because those are how you move, not opinions about where to go.
 *
 * Which pod: the agent's, by default, because that is the one with `/workspaces` - the node's
 * own disk, every workspace, every checkout and the kept artifacts. Point it at another pod and
 * it shows that pod's filesystem instead, which is a different real filesystem, not a view of
 * the same one. The header says which.
 */
export default {
  name: 'FileExplorer',

  components: {
    Box, PodFileViewer, Row, Stack, UiBadge, UiButton, UiChip, UiCode, UiIcon, UiIconButton, UiTable, UiText,
  },

  props: {
    /** The pod whose filesystem this is. Empty means the agent pod, which pod.ts defaults to. */
    pod:       { type: String, default: '' },
    container: { type: String, default: undefined },
    namespace: { type: String, default: undefined },
    /** Where to open. The root, so nothing is hidden behind a chosen starting point. */
    start:     { type: String, default: '/' },
  },

  emits: ['close'],

  data() {
    return {
      /*
       * Which pod to read, resolved rather than assumed.
       *
       * `pod` defaults to empty, and the first version of this took that to mean "the agent
       * pod, which pod.ts defaults to" - but pod.ts defaults the NAMESPACE and the CONTAINER,
       * never the pod's name, and a name is the one thing an exec cannot do without. Every
       * listing went to a URL with an empty name, came back with nothing, and was drawn as an
       * empty directory: a broken read that looked like an answer, on every path.
       */
      resolved: this.pod,
      install: installState,
      path:    this.start,
      entries: [],
      omitted: 0,
      total:   0,
      loading: true,
      error:   '',
      /** The file being looked at, when a row is clicked. */
      open:    '',
      /** Paths visited, so Back is a history rather than a parent walk. */
      history: [],
    };
  },

  computed: {
    target() {
      return {
        pod: this.resolved, container: this.container, namespace: this.namespace,
      };
    },

    crumbs() {
      return crumbs(this.path);
    },

    headers() {
      return FS_HEADERS;
    },

  },

  watch: {
    path: {
      immediate: true,
      handler() {
        this.read();
      },
    },
  },

  mounted() {
    this.onKey = (event) => {
      if (event.key === 'Escape' && !this.open) {
        this.$emit('close');
      }
    };
    window.addEventListener('keydown', this.onKey);
  },

  beforeUnmount() {
    window.removeEventListener('keydown', this.onKey);
  },

  methods: {
    humanSize,
    shared,

    /** The agent pod's name, when this was not given one. Nothing can be read without it. */
    async resolvePod() {
      if (this.resolved) {
        return true;
      }
      this.resolved = (await agentPod().catch(() => null)) || '';

      if (!this.resolved) {
        this.loading = false;
        this.error = 'There is no agent pod running, so there is no filesystem to read. It comes back on its own; the Agents page says what it is doing.';

        return false;
      }

      return true;
    },

    async read() {
      this.loading = true;
      this.error = '';

      if (this.install.admin === false) {
        this.loading = false;
        this.entries = [];
        this.omitted = 0;
        this.total = 0;
        this.error = 'Only administrators can browse the filesystem.';

        return;
      }

      const asked = this.path;

      try {
        let listing;

        if (!this.pod) {
          listing = await devApi(`/system/fs?path=${ encodeURIComponent(asked) }`);
          if (listing?.pod) {
            this.resolved = listing.pod;
          }
        } else {
          if (!await this.resolvePod()) {
            return;
          }
          listing = await listPodEntries(this.target, asked);
        }

        // The directory may have changed under a slow read: only the answer to the question
        // being asked now is allowed to land.
        if (this.path !== asked) {
          return;
        }
        this.entries = listing.entries || [];
        this.omitted = listing.omitted || 0;
        this.total = listing.total ?? this.entries.length;
      } catch (e) {
        if (this.path !== asked) {
          return;
        }
        this.entries = [];
        this.omitted = 0;
        this.total = 0;
        this.error = String(e?.message || e);
      } finally {
        if (this.path === asked) {
          this.loading = false;
        }
      }
    },

    go(path) {
      if (path === this.path) {
        this.read();

        return;
      }
      this.history.push(this.path);
      this.path = path;
    },

    back() {
      const to = this.history.pop();

      if (to !== undefined) {
        this.path = to;
      }
    },

    up() {
      this.go(parentPath(this.path));
    },

    /** A directory is walked into; anything else is opened, which is a read of real bytes. */
    click(entry) {
      if (isWalkable(entry)) {
        this.go(childPath(this.path, entry.name));

        return;
      }
      if (entry.broken || entry.loop) {
        return;
      }
      this.open = childPath(this.path, entry.name);
    },

    icon(entry) {
      if (entry.kind === 'link') {
        return entry.broken || entry.loop ? 'icon-warning' : 'icon-external-link';
      }
      if (entry.kind === 'dir') {
        return 'icon-folder';
      }

      return entry.kind === 'file' ? 'icon-file' : 'icon-gear';
    },

    when(ms) {
      if (!ms) {
        return '';
      }
      const date = new Date(ms);

      return Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
    },

    iconTone(entry) {
      if (entry.kind === 'dir') {
        return 'accent';
      }
      if (entry.kind === 'link') {
        return entry.broken || entry.loop ? 'error' : 'attention';
      }

      return 'muted';
    },

    /** What a symlink row says after the arrow. A broken one says so where the size would be. */
    note(entry) {
      if (entry.loop) {
        return 'points at itself';
      }
      if (entry.broken) {
        return 'points at nothing';
      }

      return '';
    },
  },
};
</script>

<template>
  <Stack
    gap="2"
    fill
  >
    <Row
      gap="2"
      align="center"
      wrap
    >
      <UiIconButton
        icon="icon-chevron-left"
        size="sm"
        aria-label="Back"
        :disabled="!history.length"
        @click="back"
      />
      <UiIconButton
        icon="icon-chevron-up"
        size="sm"
        aria-label="Up one directory"
        :disabled="path === '/'"
        @click="up"
      />
      <UiIconButton
        icon="icon-refresh"
        size="sm"
        aria-label="Read this directory again"
        @click="read"
      />

      <Box as="nav">
        <Row
          gap="1"
          align="center"
          wrap
        >
          <template
            v-for="(crumb, i) in crumbs"
            :key="crumb.path"
          >
            <UiText
              v-if="i"
              mono
              tone="muted"
            >
              /
            </UiText>
            <UiChip
              :selected="crumb.path === path"
              size="xs"
              @click="go(crumb.path)"
            >
              {{ crumb.name }}
            </UiChip>
          </template>
        </Row>
      </Box>
    </Row>

    <Box
      bordered
      radius="ctl"
      fill
      scroll="both"
    >
      <Box
        v-if="loading"
        pad="3"
      >
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          Reading {{ path }}…
        </UiText>
      </Box>
      <Box
        v-else-if="error"
        pad="3"
      >
        <UiText
          as="p"
          size="sm"
          tone="error"
        >
          {{ error }}
        </UiText>
      </Box>
      <Box
        v-else-if="!entries.length"
        pad="3"
      >
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          This directory is empty.
        </UiText>
      </Box>

      <UiTable
        v-else
        :headers="headers"
        :rows="entries"
        key-field="name"
        :search="false"
        :paging="false"
      >
        <template #cell:name="{ row }">
          <Row
            gap="2"
            align="center"
            wrap
          >
            <UiIcon
              :name="icon(row)"
              size="sm"
              :tone="iconTone(row)"
            />
            <UiButton
              variant="link"
              size="small"
              :disabled="row.broken || row.loop"
              @click="click(row)"
            >
              <UiText
                mono
                size="sm"
              >
                {{ row.name }}
              </UiText>
            </UiButton>
            <UiText
              v-if="row.kind === 'link'"
              size="xs"
              tone="muted"
              mono
            >
              → {{ row.target }}
            </UiText>
            <UiBadge
              v-if="note(row)"
              tone="error"
              size="xs"
            >
              {{ note(row) }}
            </UiBadge>
            <UiBadge
              v-else-if="shared(row)"
              tone="muted"
              size="xs"
              :title="`This file has ${ row.links } names on this disk - the same inode, shared between workspaces. Writing through one writes through all of them.`"
            >
              {{ row.links }} names
            </UiBadge>
          </Row>
        </template>
        <template #cell:size="{ row }">
          <UiText
            size="sm"
            mono
          >
            {{ row.kind === 'dir' ? '' : humanSize(row.size) }}
          </UiText>
        </template>
        <template #cell:mtime="{ row }">
          <UiText
            size="sm"
            tone="muted"
          >
            {{ when(row.mtime) }}
          </UiText>
        </template>
        <template #cell:inode="{ row }">
          <UiText
            size="sm"
            tone="muted"
            mono
          >
            {{ row.inode || '' }}
          </UiText>
        </template>
      </UiTable>

      <Box
        v-if="omitted"
        pad="3"
      >
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          Showing {{ entries.length }} of {{ total }} entries; {{ omitted }} not listed.
        </UiText>
      </Box>
    </Box>

    <UiText
      as="p"
      size="xs"
      tone="muted"
    >
      <template v-if="!pod">
        Read-only view from this Rancher's node filesystem (administrators only).
      </template>
      <template v-else-if="resolved">
        Read live from <UiCode>{{ resolved }}</UiCode> in <UiCode>{{ namespace || 'dev-agents' }}</UiCode>, which has the node's own disk mounted.
      </template>
      <template v-else>
        Looking for the agent pod…
      </template>
    </UiText>

    <PodFileViewer
      v-if="open"
      :pod="resolved"
      :container="container"
      :namespace="namespace"
      :path="open"
      @close="open = ''"
    />
  </Stack>
</template>
