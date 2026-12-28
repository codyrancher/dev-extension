<script>
import { mapGetters } from 'vuex';
import { resourceNames } from '@shell/utils/string';
import { Stack, UiBanner, UiText } from '../ui';
import { PROVISIONING_CLUSTER } from '../config/types';

/**
 * What Rancher's delete dialog says of an Installation: which one it is, and the cluster that goes with it.
 *
 * Rancher hands a model's `warnDeletionMessage`, and why a delete failed, to a slot its name field does not have, so
 * neither shows when a name has to be typed. That is exactly when a cluster is deleted too, so both are said here, which
 * Rancher draws above the name.
 */
export default {
  name:         'PromptRemoveAppInstance',
  inheritAttrs: false,

  components: { Stack, UiBanner, UiText },

  props: {
    /** The Installations to delete. */
    value: {
      type:    Array,
      default: () => [],
    },

    names: {
      type:    Array,
      default: () => [],
    },

    type: {
      type:    String,
      default: '',
    },

    /** Why the last press of Delete did not work, in Rancher's words or as it was thrown. */
    error: {
      type:    [String, Error, Object, Array],
      default: '',
    },
  },

  data() {
    /** The read of the clusters is over, whether or not it brought them. */
    return { asked: false };
  },

  // A page whose list of clusters never came would leave out the cluster of an Installation that no longer asks for one.
  async created() {
    try {
      await this.$store.dispatch('management/findAll', { type: PROVISIONING_CLUSTER });
    } catch {
      // Said in the dialog (`unsure`).
    }
    this.asked = true;
  },

  computed: {
    ...mapGetters({ t: 'i18n/t' }),

    clusters() {
      return this.value.map((installation) => installation.takenCluster).filter(Boolean);
    },

    /** Every one of them, however many: Rancher's own list of names stops at five. */
    clusterNames() {
      return [this.clusters.slice(0, -1).join(this.t('generic.comma')), ...this.clusters.slice(-1)].filter(Boolean).join(this.t('generic.and'));
    },

    /** An Installation that names no cluster, with no list of clusters to say that it has none. */
    unsure() {
      return this.value.some((installation) => !installation.clustersRead && !installation.takenCluster);
    },

    problem() {
      return [].concat(this.error || []).map((e) => (typeof e === 'string' ? e : e?.message || '')).filter(Boolean).join(' ');
    },
  },

  methods: { resourceNames },
};
</script>

<template>
  <Stack gap="0">
    <UiText as="div">
      {{ t('promptRemove.attemptingToRemove', { type }) }} <UiText v-clean-html="resourceNames(names, null, t)" />
    </UiText>
    <UiBanner
      v-if="clusters.length"
      color="warning"
      :label="t('appsPlus.instance.removesCluster', { count: clusters.length, names: clusterNames })"
    />
    <UiBanner
      v-if="unsure"
      color="warning"
      :label="t(asked ? 'appsPlus.instance.clustersUnread' : 'appsPlus.instance.clustersReading')"
    />
    <UiBanner
      v-if="problem"
      color="error"
      :label="problem"
    />
  </Stack>
</template>
