<script>
// Give a group access (multi-user Phase 5, design.md §6.4, N1.5): one Rancher group, so everyone in it can use Workbench.
import AccessPicker from './AccessPicker.vue';
import { searchRancherGroups, setAccessGroup } from '../../api';

export default {
  name: 'GroupAccessSheet',

  components: { AccessPicker },

  props: {
    /** Currently configured group name (empty when no group is set yet). */
    currentGroup: { type: String, default: '' },
  },

  emits: ['close', 'saved'],

  methods: {
    async search(q) {
      return (await searchRancherGroups(q) || []).map((g) => ({
        value:  String(g.id || g.groupId || ''),
        label:  String(g.name || g.displayName || g.id || ''),
        detail: String(g.kind || g.detail || ''),
      }));
    },

    save(option) {
      return setAccessGroup(option.value, option.label);
    },
  },
};
</script>

<template>
  <AccessPicker
    name="group-access"
    :title="currentGroup ? 'Change the group' : 'Give a group access'"
    what="Everyone in one Rancher group can use Workbench."
    use="People who join the group get access the next time they open Workbench. People who leave it lose it."
    label="Group"
    placeholder="Find a group"
    none="This Rancher signs people in without groups. Give access to people one at a time."
    face="Use this group"
    :search="search"
    :save="save"
    :no-match="(q) => `No group matches “${ q }”.`"
    unread="Rancher's groups could not be searched. Type again to try again."
    :done-words="(name) => `Using ${ name }`"
    :could-not="(name) => `Could not use ${ name }`"
    @saved="$emit('saved', $event)"
    @close="$emit('close')"
  />
</template>
