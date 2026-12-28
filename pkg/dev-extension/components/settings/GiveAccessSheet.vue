<script>
// Give access to Workbench (multi-user Phase 5, design.md §6.4, N1.1): one Rancher user, found by name.
import AccessPicker from './AccessPicker.vue';
import { searchRancherUsers, givePersonAccess } from '../../api';

export default {
  name: 'GiveAccessSheet',

  components: { AccessPicker },

  props: {
    /** User IDs that already have access (excluded from search results). */
    existingIds: { type: Array, default: () => [] },
  },

  emits: ['close', 'given'],

  methods: {
    async search(q) {
      const skip = new Set(this.existingIds.map(String));

      return (await searchRancherUsers(q) || []).map((u) => ({
        value:  String(u?.id || u?.userId || ''),
        label:  String(u?.name || u?.displayName || u?.username || u?.id || ''),
        detail: u?.username ? `@${ u.username }` : '',
      })).filter((option) => option.value && !skip.has(option.value));
    },

    save(option) {
      return givePersonAccess(option.value);
    },

    openRancherUsers() {
      window.open('/dashboard/c/_/auth/management.cattle.io.user', '_blank', 'noopener');
    },
  },
};
</script>

<template>
  <AccessPicker
    name="give-access"
    title="Give access to Workbench"
    what="Turns Workbench on for one person on this Rancher."
    use="They get their own workspaces, notes and agents. Their agent runs only while they use it."
    label="Person"
    placeholder="Find a Rancher user"
    none="Nobody else has a login on this Rancher yet. Add users in Rancher first."
    none-action="Open Users in Rancher"
    face="Give access"
    :search="search"
    :save="save"
    :no-match="(q) => `No Rancher user matches “${ q }”.`"
    unread="Rancher's users could not be searched. Type again to try again."
    :done-words="() => 'Access given'"
    :could-not="(name) => `Could not give ${ name } access`"
    @none="openRancherUsers"
    @saved="$emit('given', $event)"
    @close="$emit('close')"
  />
</template>
