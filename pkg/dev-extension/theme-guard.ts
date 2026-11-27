// The theme is the person's, saved to their account as Rancher saves it; only a write nobody made by hand
// stops short of the account. Why, and what it replaced, is in theme-pref.mjs - read that first.
import { THEME } from '@shell/store/prefs';
import { whenDashboardStore } from './dashboard-app';
import { guardedThemeDefinition, themeWriteAllowed } from './theme-pref.mjs';
import { automationOf } from './visit-gate.mjs';

/** One install per page, however many times the bundle is evaluated. */
let installed = false;

/** Whether a theme write now is the person's own: a real press moments ago, in a visible tab, not automated. */
function interactive(): boolean {
  try {
    return themeWriteAllowed({
      // A capture tool's tab is marked (visit-gate.mjs): its clicks are real input, and still not the person's.
      automated: !!automationOf(window),
      webdriver: navigator.webdriver === true,
      active:    (navigator as any).userActivation?.isActive,
      visible:   document.visibilityState === 'visible',
    });
  } catch {
    // A page with no navigator to ask is not one anybody is pressing keys in.
    return false;
  }
}

/** Let Rancher save the theme to the account, as it does, unless the write came from script alone. */
export function guardThemeWrites(): void {
  if (installed) {
    return;
  }
  installed = true;
  // Now, while the address still has it: `?dev-automation=1` is kept for the tab from here on.
  automationOf(window);

  whenDashboardStore((store) => {
    // The prefs module is Rancher's: a dashboard without this pref gets nothing invented for it.
    const definition = guardedThemeDefinition(store.state?.prefs?.definitions?.[THEME], interactive);

    if (definition) {
      store.commit('prefs/setDefinition', { name: THEME, definition });
    }
  });
}
