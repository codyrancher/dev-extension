// The scope a module's store runs its watchers in: the tab's, not a component's.
//
// A store such as inbox.ts or setup-status.ts starts following its sources the first time anything asks, and the
// first to ask is a component (the bell's `mounted`, the shell's render). Vue gives every watcher made while a
// component is current to that component, and stops it when the component unmounts. The store starts once per tab,
// so when that component went (leaving Workbench for a Rancher page, or signing in again after the session
// expired), the store's watchers stopped for good: it kept writing its state and never derived anything from it
// again. That is how the inbox's Dismiss came to save a mark and leave the item on screen (2026-12-03).
//
// A detached scope belongs to no component, so what runs in it lives as long as the tab.
import { effectScope } from 'vue';

const STORE_SCOPE = effectScope(true);

/** Run a store's `start`, so the watchers it makes outlive whichever component asked first. */
export function storeScopeRun(start) {
  return STORE_SCOPE.run(start);
}
