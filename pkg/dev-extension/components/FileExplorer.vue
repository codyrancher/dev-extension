<script>
import { devApi } from '../http';
import { installState } from '../install-state';
import { NarrowMixin } from '../design/narrow';
import {
  isWalkable, shared, childPath, parentPath, crumbs, humanSize,
} from '../fs-listing.mjs';
import PodFileViewer from './PodFileViewer';
import {
  Box, Row, Stack, UiBadge, UiBreadcrumbs, UiButton, UiIcon, UiIconButton, UiTable, UiText,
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
 * It is read by dev-api in the pod that has the node's disk mounted, which its answer names; a file is opened from there.
 */
export default {
  name: 'FileExplorer',

  mixins: [NarrowMixin],

  components: {
    Box, PodFileViewer, Row, Stack, UiBadge, UiBreadcrumbs, UiButton, UiIcon, UiIconButton, UiTable, UiText,
  },

  data() {
    return {
      /** The pod the listing came from and its namespace, as dev-api names them: a file is opened from there. */
      pod:       '',
      namespace: '',
      install: installState,
      path:    '/',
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
    crumbs() {
      return crumbs(this.path);
    },

    crumbItems() {
      return this.crumbs.map((c) => ({ label: c.name, value: c.path }));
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

  methods: {
    humanSize,
    shared,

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
        const listing = await devApi(`/system/fs?path=${ encodeURIComponent(asked) }`);

        // The directory may have changed under a slow read: only the answer to the question
        // being asked now is allowed to land.
        if (this.path !== asked) {
          return;
        }
        this.pod = listing.pod || '';
        this.namespace = listing.namespace || '';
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
    <Stack
      v-if="narrow"
      gap="1"
    >
      <Row
        gap="2"
        align="center"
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
      </Row>

      <UiBreadcrumbs
        :items="crumbItems"
        mono
        @select="go"
      />
    </Stack>

    <Row
      v-else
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

      <UiBreadcrumbs
        :items="crumbItems"
        mono
        @select="go"
      />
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
      Read-only view from this Rancher's node filesystem (administrators only).
    </UiText>

    <PodFileViewer
      v-if="open"
      :pod="pod"
      :namespace="namespace || undefined"
      :path="open"
      @close="open = ''"
    />
  </Stack>
</template>
