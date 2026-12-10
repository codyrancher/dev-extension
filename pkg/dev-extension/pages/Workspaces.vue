<script>
// The workspaces list: the harness's home page, on Kubernetes.
//
// The rows are plain objects rather than Steve models, so this is the product's DevTable
// (SortableTable underneath) instead of ResourceTable: there is no single schema behind a
// workspace (it is a namespace joined to a Deployment) and nothing for ResourceTable's
// schema-driven columns to read. Everything else about the table is the shell's, including the
// state badge and the live age.
import {
  Page, Row, UiLoading, UiBanner, UiButton, UiTable, UiDialog, UiLink
} from '../ui';
import ask from '../components/ask';
import {
  deleteWorkspace, listAllWorkspaces, takeRegistrar, setWorkspaceRunning, meNow, readMe
} from '../api';
import { meRecordKeeps } from '../me-record.mjs';
import { watch } from '../events';
import { lastWorkspace } from '../recent';
import { openCreateWorkspace } from '../create-workspace';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE
} from '../config/constants';

// How often the list would re-read the cluster if it had to. Workspaces change state without
// anything on this page doing it - a pull finishes, a pod crashes - and Steve's websocket only
// carries resources the store is watching, which these are not. So it is dev-api's event socket
// that says when the projection moved, and this is the cadence the fallback polls at when there
// is no socket to be had.
const REFRESH_MS = 5000;

export default {
  name: 'DevWorkspaces',

  components: {
    UiTable, UiLoading, UiBanner, UiButton, UiDialog, UiLink, Page, Row
  },

  mixins: [ask],

  async fetch() {
    const [rows] = await Promise.all([listAllWorkspaces(), readMe().catch(() => null)]);

    this.rows = rows;

    // Straight through to a workspace. This page is the product's landing route, so pressing Dev
    // in Rancher's rail arrives here, and what somebody wants on arriving is a workspace rather
    // than a list of them: the one they were in, or failing that the first one there is.
    //
    // Which leaves this list on screen in exactly one case, which is the one it is useful in:
    // there are no workspaces yet, and what it shows is how to make one.
    //
    // `replace` rather than `push`, so Back goes where it went before rather than bouncing off
    // this page and being redirected again.
    // Unless it was asked for. The redirect makes the landing route useful and would otherwise
    // make this page unreachable, and it is the only place a workspace can be stopped: a
    // crash-looping one is exactly when somebody needs it. The sidebar's template heading links
    // here with this, which is the way back in.
    const asked = this.$route.query.all !== undefined;
    const last = lastWorkspace();
    const going = asked ? null : (this.ownRows.find((row) => row.name === last) || this.ownRows[0]);

    if (going) {
      this.$router.replace({
        name:   WORKSPACE_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: going.name },
      });
    }
  },

  data() {
    return {
      rows:         [],
      error:        '',
      // Names with a start or stop in flight, so their buttons cannot be pressed twice
      // before the list has caught up with the first press.
      busy:         [],
      stopRegistrar: null,
      headers:      [
        {
          name:          'state',
          label:         'State',
          value:         'state',
          sort:          ['state', 'name'],
          formatter:     'BadgeStateFormatter',
          // `arbitrary` is what lets the formatter colour a bare string; without it it wants
          // a Steve model with a stateBackground of its own.
          formatterOpts: { arbitrary: true },
          width:         120,
        },
        {
          name: 'name', label: 'Name', value: 'name', sort: ['name']
        },
        {
          name: 'app', label: 'App', value: 'app', sort: ['app', 'name']
        },
        {
          name: 'namespace', label: 'Namespace', value: 'namespace', sort: ['namespace']
        },
        {
          name:      'age',
          label:     'Age',
          value:     'createdAt',
          sort:      ['createdAt:desc'],
          formatter: 'LiveDate',
          width:     100,
        },
        {
          name: 'actions', label: '', align: 'right', width: 230
        },
      ],
    };
  },

  computed: {
    /** From Finish on, the viewer's own workspaces and those with no owner (P2.13 part 2, me-record.mjs meRecordKeeps). */
    ownRows() {
      return this.rows.filter((row) => meRecordKeeps(meNow.record, row.owner));
    },
  },

  mounted() {
    // The frame is the list: taken as it is rather than read back.
    this.stopRegistrar = watch('/registrar', (doc) => {
      const rows = takeRegistrar(doc);

      if (rows) {
        this.rows = rows;
      }
    }, { every: REFRESH_MS });
  },

  beforeUnmount() {
    this.stopRegistrar?.();
  },

  methods: {
    openCreate() {
      openCreateWorkspace();
    },

    workspaceTo(workspace) {
      return {
        name:   WORKSPACE_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: workspace.name },
      };
    },

    // The poll, deliberately quieter than $fetch: a failure here is usually a request that
    // raced a page change, and replacing the table with an error because one poll missed
    // would be worse than showing the previous rows for another five seconds.
    async refresh() {
      try {
        this.rows = await listAllWorkspaces();
      } catch { /* the next poll will say if it is more than a blip */ }
    },

    isBusy(workspace) {
      return this.busy.includes(workspace.name);
    },

    async run(workspace, action) {
      this.error = '';
      this.busy = [...this.busy, workspace.name];

      try {
        await action();
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.busy = this.busy.filter((name) => name !== workspace.name);
      }
    },

    start(workspace) {
      return this.run(workspace, () => setWorkspaceRunning(workspace.name, true));
    },

    stop(workspace) {
      return this.run(workspace, () => setWorkspaceRunning(workspace.name, false));
    },

    /*
     * Deleting a workspace deletes its namespace, which is not something to do on a stray click,
     * so it is asked about by name first - and the delete runs with the question still up, its
     * button spinning, so the few seconds it takes are seen to be taken.
     */
    async confirmDelete(workspace) {
      this.error = '';
      try {
        const gone = await this.askQuestion({
          title:        `Delete ${ workspace.name }?`,
          message:      `This removes the Apps Plus installation ${ workspace.name }, and with it the namespace ${ workspace.namespace } and everything in it. It cannot be undone.`,
          confirmLabel: 'Delete',
          danger:       true,
          work:         () => deleteWorkspace(this.$store, workspace.name),
        });

        if (gone) {
          this.refresh();
        }
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },
  },
};
</script>

<template>
  <UiLoading v-if="$fetchState.pending" />
  <Page
    v-else
    title="Workspaces"
    lede="Development environments for issues, pull requests, and reviews."
  >
    <template #actions>
      <UiButton
        variant="primary"
        @click="openCreate"
      >
        Create
      </UiButton>
    </template>

    <UiBanner
      v-if="$fetchState.error"
      color="error"
      :label="`Could not list workspaces: ${ $fetchState.error }`"
    />
    <UiBanner
      v-else-if="error"
      color="error"
      :label="error"
    />

    <UiTable
      :headers="headers"
      :rows="ownRows"
      key-field="name"
      default-sort-by="name"
      :search="true"
      :paging="true"
      empty="There are no workspaces yet. Create one to get started."
    >
      <template #cell:name="{ row }">
        <UiLink :to="workspaceTo(row)">
          {{ row.name }}
        </UiLink>
      </template>

      <template #cell:actions="{ row }">
        <Row
          gap="3"
          justify="end"
        >
          <UiButton
            v-if="row.state === 'stopped'"
            variant="tertiary"
            size="small"
            left-icon="play"
            :disabled="isBusy(row)"
            @click="start(row)"
          >
            Start
          </UiButton>
          <UiButton
            v-else
            variant="tertiary"
            size="small"
            left-icon="pause"
            :disabled="isBusy(row) || row.state === 'removing'"
            @click="stop(row)"
          >
            Stop
          </UiButton>
          <UiButton
            variant="tertiary"
            size="small"
            left-icon="terminal"
            @click="$router.push(workspaceTo(row))"
          >
            Open
          </UiButton>
          <UiButton
            variant="tertiary"
            size="small"
            left-icon="trash"
            :disabled="row.state === 'removing'"
            @click="confirmDelete(row)"
          >
            Delete
          </UiButton>
        </Row>
      </template>
    </UiTable>

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Page>
</template>
