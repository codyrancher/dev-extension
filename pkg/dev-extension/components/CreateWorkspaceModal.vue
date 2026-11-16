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
import { Banner } from '@components/Banner';
import { RcButton } from '@components/RcButton';
import DevModal from './DevModal.vue';
import {
  createWorkspace, workspaceNameError, workspaceNamespace, listClusters, readableBytes
} from '../api';
import { listApps, appsPlusAvailable } from '../apps';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { defaultRancher } from '../ranchers';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE, DEFAULT_APP, LTE_APP, APP
} from '../config/constants';
import { identityLeasedName } from '../workspace-identity.mjs';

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
    AsyncButton, DevModal, LabeledSelect, LabeledInput, Banner, RcButton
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
  <DevModal
    title="Create workspace"
    size="medium"
    :dismissible="false"
    @close="$emit('close')"
  >
    <p class="dev-create__intro">
      A workspace is an installation of an Apps Plus app. The app says what runs;
      <router-link
        :to="appsTo"
        @click="$emit('close')"
      >
        Apps Plus
      </router-link>
      is where one is made or changed.
    </p>

    <Banner
      v-if="made"
      color="success"
      :closable="true"
      @close="made = ''"
    >
      <div class="dev-create__made">
        <span>{{ made }} is starting. It is in the sidebar; this stayed open so you can make another.</span>
        <RcButton
          variant="secondary"
          size="small"
          @click="$router.push(madeTo); $emit('close')"
        >
          Open it
        </RcButton>
      </div>
    </Banner>
    <Banner
      v-if="error"
      color="error"
      :label="error"
    />

    <Banner
      v-if="!appsPlus"
      color="warning"
      label="Apps Plus is not installed in this Rancher, and it is what holds workspace templates. Install the apps-plus extension and reload."
    />
    <Banner
      v-else-if="appsError"
      color="error"
      :label="`Could not read the apps: ${ appsError }`"
    />
    <Banner
      v-else-if="!loading && !apps.length"
      color="info"
    >
      There are no Apps Plus apps yet, so there is nothing to make a workspace from.
      <router-link
        :to="appsTo"
        @click="$emit('close')"
      >
        Make one in Apps Plus
      </router-link>.
    </Banner>

    <div class="dev-create__form">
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

      <!--
        Which part you play in it, and so which section of the nav it is in: what the name says
        until something else is picked. Developer draws it as work with stages (fix, PR, review);
        Other is the same page without them.
      -->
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

      <!--
        The Rancher the workspace's dev server talks to. Empty is the one this cluster belongs
        to; a team's shared Rancher goes here when the infrastructure is kept apart from the
        tools, which is the usual arrangement. Only the apps that declare a rancherUrl value use
        it; the rest ignore it.
      -->
      <LabeledInput
        v-model:value="rancherUrl"
        label="Rancher URL (optional)"
        placeholder="https://rancher.example.com - empty means the one this cluster belongs to"
      />

      <!--
        Which cluster hosts it. The free memory and disk are beside each name because that is the
        question somebody is actually answering: not which cluster, but which one has room for a
        checkout, an install and a compile.
      -->
      <LabeledSelect
        v-model:value="cluster"
        label="Cluster"
        :options="clusterOptions"
        option-label="label"
        option-key="value"
        :reduce="(entry) => entry.value"
        :clearable="false"
      />
    </div>

    <Banner
      v-if="shownNameError"
      color="error"
      :label="shownNameError"
    />
    <Banner
      v-else-if="namespace && selected && !error"
      color="info"
      :label="`Installs ${ selected.label } as ${ finalName } on ${ cluster }, in the namespace ${ namespace }, under ${ roleLabel } in the nav.`"
    />

    <template #footer>
      <AsyncButton
        mode="create"
        :disabled="!name || !app"
        @click="create"
      />
      <RcButton
        variant="secondary"
        @click="$emit('close')"
      >
        {{ made ? 'Close' : 'Cancel' }}
      </RcButton>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
  .dev-create {
    &__intro {
      margin:     0 0 var(--dev-space-4);
      color:      var(--muted);
      line-height: 1.5;
    }

    // The banner's sentence and its button on one line, the button at the end: the sentence is
    // what happened and the button is the only thing to do about it.
    &__made {
      display:         flex;
      align-items:     center;
      justify-content: space-between;
      gap:             var(--dev-space-3);
      flex-wrap:       wrap;
    }

    &__form {
      display:        flex;
      flex-direction: column;
      gap:            var(--dev-space-4);
      margin-bottom:  var(--dev-space-4);
    }
  }
</style>
