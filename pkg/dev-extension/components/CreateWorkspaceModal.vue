<script>
// Create a workspace: a name, an Apps Plus app to make it from, its role and a cluster to put it on.
//
// A dialog over whatever page asked for it (create-workspace.ts), mounted once by the product's
// shell. It was a page of its own, which took the person away from where they were to make one.
//
// The app list is Apps Plus's own: every App in the cluster that is a workspace, with a link to
// where one is made or changed. A workspace of an App is an Installation of it, which is why the
// banner under the form says so rather than naming an image.
import AsyncButton from '@shell/components/AsyncButton';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { LabeledInput } from '@components/Form/LabeledInput';
import {
  Row, Stack, UiBanner, UiButton, UiLink, UiModal, UiText,
} from '../ui';
import {
  createWorkspace, workspaceNameError, workspaceNamespace, listClusters, readableBytes
} from '../api';
import { listApps, appsPlusAvailable } from '../apps';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { defaultRancher } from '../ranchers';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE, DEFAULT_APP, LTE_APP, APP
} from '../config/constants';
import { identityLeasedName, identityQuoted, identityTitle } from '../workspace-identity.mjs';
import { requireSetup } from '../setup-status';
import { workspaceLine } from '../room';
import { roomToolNotice } from '../room-words.mjs';
import { workspaceSetups } from '../workspace-service';

/**
 * What the two kinds of workspace are, in the fewest words that say which to pick.
 *
 * Keyed by App id, so an App nobody here knows about still shows its own description. The
 * difference that matters is not what is installed but what is running when nobody is looking.
 */
const KINDS = {
  [LTE_APP]: {
    name: 'Leased',
    what: 'holds the work and runs nothing; a dev server, browser, storybook or Rancher is attached while it is needed',
  },
  [DEFAULT_APP]: {
    name: 'All-in-one',
    what: 'a dev server and a browser in the pod, running from the moment it starts',
  },
};

export default {
  name: 'CreateWorkspaceModal',

  components: {
    AsyncButton, LabeledSelect, LabeledInput, Row, Stack, UiBanner, UiButton, UiLink, UiModal, UiText,
  },

  props: {
    /** A name to start from: My Work's `issue-123`. */
    initialName: {
      type:    String,
      default: '',
    },
    /** An App to start from, by id; the leased one when empty. */
    initialApp: {
      type:    String,
      default: '',
    },
  },

  emits: ['close'],

  data() {
    return {
      name:      this.initialName,
      clusters:  [],
      cluster:   'local',
      rancherUrl: '',
      /** The role picked; '' follows the name (see impliedRole) until one is picked. */
      role:      '',
      apps:      [],
      app:       '',
      appsError: '',
      error:     '',
      loading:   true,
      /** The last workspace this dialog made, so the banner can say so and link to it. */
      made:      '',
      touched:   false,
    };
  },

  async created() {
    const [clusters, apps] = await Promise.all([
      listClusters().catch(() => []),
      listApps(this.$store).catch((e) => {
        this.appsError = e.message || String(e);

        return [];
      }),
    ]);

    // The local cluster only: dev-api makes every workspace (workspace-service.ts), and it makes
    // them where it runs. The picker still shows the room there is.
    this.clusters = clusters.filter((entry) => entry.id === 'local');
    this.cluster = this.clusters[0]?.id || 'local';
    // Workspace apps only: a build or a browser is not something to make a workspace of.
    this.apps = apps.filter((app) => app.workspace);

    const knownApp = (id) => this.apps.some((app) => app.id === id) && id;

    // New workspaces are leased ones unless the opener says otherwise: the checkout and the
    // command-line tools, with a dev server, a storybook, a Rancher or a browser attached only
    // while the work needs it. The all-in-one App is still in the picker.
    this.app = knownApp(this.initialApp) || knownApp(LTE_APP) || knownApp(DEFAULT_APP) || this.apps[0]?.id || '';
    // The starred Rancher (the sidebar's Ranchers list).
    this.rancherUrl = await defaultRancher().catch(() => '');
    this.loading = false;
  },

  computed: {
    appsPlus() {
      return appsPlusAvailable(this.$store);
    },

    /**
     * The kinds of workspace, as a choice rather than as a list of App names.
     *
     * The nav no longer has a section per App - it has one per part you play, which is the
     * question a day is sorted by - so this is where the two kinds are told apart, and the
     * difference between them is worth a sentence rather than the first eighty characters of
     * an App's description. Any other workspace App somebody makes still appears, described
     * the way it describes itself.
     */
    appOptions() {
      return this.apps.map((app) => ({
        value: app.id,
        label: KINDS[app.id] ? `${ KINDS[app.id].name } - ${ KINDS[app.id].what }` : (app.description ? `${ app.label } - ${ app.description.slice(0, 80) }` : app.label),
      }));
    },

    clusterOptions() {
      return this.clusters.map((entry) => ({
        value: entry.id,
        label: `${ entry.name } (MEM ${ readableBytes(entry.memoryFree) }, DSK ${ readableBytes(entry.diskFree) })`,
      }));
    },

    /**
     * The nav section the name alone would put it in: `pr-` Reviewer, `sure-` Jira, `issue-` Developer.
     * The same reading dev-api labels a workspace made from this name with (step 17), since this
     * dialog sends no context of its own.
     */
    impliedRole() {
      return roleOf({ name: this.finalName });
    },

    /**
     * The role it is made with: the one picked, else the name's. Stamped on the Installation
     * (`dev.rancher.io/role`), so the workspace is in that section of the nav - and a developer's
     * workspace is drawn as work with stages - whatever it is called.
     */
    chosenRole() {
      return this.role || this.impliedRole;
    },

    roleOptions() {
      return ROLES.map(({ id, label }) => ({ value: id, label: id === this.impliedRole ? `${ label } (from the name)` : label }));
    },

    roleLabel() {
      return ROLES.find(({ id }) => id === this.chosenRole)?.label || this.chosenRole;
    },

    nameError() {
      return workspaceNameError(this.name);
    },

    shownNameError() {
      return this.touched ? this.nameError : '';
    },

    selected() {
      return this.apps.find((app) => app.id === this.app) || null;
    },

    /**
     * The name it will actually be created under.
     *
     * A leased workspace wears its kind in its name, and the marker is put on here rather than
     * being something to remember to type - so the banner below says what will be made, and
     * typing `issue-19001` with the leased app selected creates `lte-issue-19001`. By the rule
     * dev-api names by (identityLeasedName): not when the prefix would make the name longer than
     * a workspace name may be, which used to send dev-api a name it refused.
     */
    finalName() {
      return identityLeasedName(this.name, this.app);
    },

    /** What became of the one it just made: on its way, or its place in line when this Rancher has no room for it now. */
    madeWords() {
      const line = workspaceLine(this.made, workspaceSetups.byName[this.made]?.line);

      const title = identityTitle({ name: this.made });

      return line ? roomToolNotice(title, line) : `${ identityQuoted(title) } is starting.`;
    },

    /** The workspace this dialog just made, for the banner's button. */
    madeTo() {
      return {
        name:   WORKSPACE_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: this.made },
      };
    },

    namespace() {
      return this.nameError ? '' : workspaceNamespace(this.finalName);
    },

    /** Where Apps Plus lists its apps: the place a template is made or changed. */
    appsTo() {
      return {
        name:   'c-cluster-product-resource',
        params: {
          product: 'fleet', cluster: BLANK_CLUSTER, resource: APP
        },
      };
    },
  },

  watch: {
    name() {
      this.error = '';
    },
  },

  methods: {
    async create(done) {
      this.touched = true;
      this.error = '';

      if (this.nameError) {
        done(false);

        return;
      }

      if (!this.app) {
        this.error = 'Pick an Apps Plus app to make the workspace from.';
        done(false);

        return;
      }

      const name = this.finalName;

      // ── onboarding: a workspace clones its repository with the person's token, asked for here if it is not set ──
      if (!await requireSetup(['github', 'author'], 'A workspace clones its repository with your GitHub token.')) {
        done(false);

        return;
      }
      // ── end onboarding ──
      try {
        // The name dev-api answers is the one it made, and the one the banner opens.
        const made = await createWorkspace(this.$store, name, this.app, this.cluster, this.rancherUrl.trim() ? { rancherUrl: this.rancherUrl.trim().replace(/\/$/, '') } : {}, '', this.chosenRole);
        // Stays open rather than opening what it made: several workspaces at once is a normal
        // thing to want. The banner is the way in, the name is cleared for the next one, and the
        // sidebar has it.
        this.made = made;
        this.name = '';
        this.role = '';
        this.touched = false;
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },
  },
};
</script>

<template>
  <UiModal
    title="Create workspace"
    size="medium"
    :dismissible="false"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <UiText
        as="p"
        tone="muted"
      >
        A workspace is an installation of an Apps Plus app. The app says what runs;
        <UiLink
          :to="appsTo"
          @click="$emit('close')"
        >
          Apps Plus
        </UiLink>
        is where one is made or changed.
      </UiText>

      <!-- What Create made and the way to it, in place: the Create button itself says it is done (the notification rules). -->
      <Row
        v-if="made"
        justify="between"
        align="center"
        gap="3"
        wrap
        role="status"
      >
        <UiText>{{ madeWords }} It is on the Workspaces page; this stayed open so you can make another.</UiText>
        <UiButton
          variant="secondary"
          size="small"
          @click="$router.push(madeTo); $emit('close')"
        >
          Open it
        </UiButton>
      </Row>
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />

      <UiBanner
        v-if="!appsPlus"
        color="warning"
        label="Workspace templates are not installed: Workbench's setup could not register the Apps Plus types. An administrator can retry setup from the bell or the setup page."
      />
      <UiBanner
        v-else-if="appsError"
        color="error"
        :label="`Could not read the apps: ${ appsError }`"
      />
      <UiText
        v-else-if="!loading && !apps.length"
        size="sm"
      >
        There are no Apps Plus apps yet, so there is nothing to make a workspace from.
        <UiLink
          :to="appsTo"
          @click="$emit('close')"
        >
          Make one in Apps Plus
        </UiLink>.
      </UiText>

      <Stack gap="4">
        <LabeledInput
          v-model:value="name"
          label="Workspace name"
          :required="true"
          placeholder="my-workspace"
          @blur="touched = true"
        />

        <LabeledSelect
          v-model:value="app"
          label="Kind of workspace"
          :options="appOptions"
          option-label="label"
          option-key="value"
          :reduce="(entry) => entry.value"
          :clearable="false"
          :disabled="!apps.length"
        />

        <LabeledSelect
          :value="chosenRole"
          label="Role"
          :options="roleOptions"
          option-label="label"
          option-key="value"
          :reduce="(entry) => entry.value"
          :clearable="false"
          data-testid="dev-create-role"
          @update:value="role = $event"
        />

        <LabeledInput
          v-model:value="rancherUrl"
          label="Rancher URL (optional)"
          placeholder="https://rancher.example.com - empty means the one this cluster belongs to"
        />

        <LabeledSelect
          v-model:value="cluster"
          label="Cluster"
          :options="clusterOptions"
          option-label="label"
          option-key="value"
          :reduce="(entry) => entry.value"
          :clearable="false"
        />
      </Stack>

      <UiBanner
        v-if="shownNameError"
        color="error"
        :label="shownNameError"
      />
      <UiText
        v-else-if="namespace && selected && !error"
        size="sm"
        tone="muted"
      >
        Installs {{ selected.label }} as {{ finalName }} on {{ cluster }}, in the namespace {{ namespace }}, under {{ roleLabel }} in the nav.
      </UiText>
    </Stack>

    <template #footer>
      <AsyncButton
        mode="create"
        :disabled="!name || !app"
        @click="create"
      />
      <UiButton
        variant="secondary"
        @click="$emit('close')"
      >
        {{ made ? 'Close' : 'Cancel' }}
      </UiButton>
    </template>
  </UiModal>
</template>
