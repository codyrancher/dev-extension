<script>
// The Workspaces page: what the sidebar listed, as a page of its own (the person, 2026-11-30: "remove the workspaces
// from the navigation, let's create a separate page for that, it's a temporary change"). It is the sidebar's own list
// in its `page` mode, so the search, the rows grouped by your part in them, delete, the Ranchers and their cards are
// the ones the column drew. The chores the column ran on every page stay with the shell's copy.
//
// The older table page (Workspaces.vue) is kept beside it, unrouted, for when this change is undone.
import { Page } from '../ui';
import DevSidebar from '../components/DevSidebar.vue';

export default {
  name: 'DevWorkspacesPage',

  components: { DevSidebar, Page },
};
</script>

<template>
  <Page title="Workspaces">
    <DevSidebar mode="page" />
  </Page>
</template>
