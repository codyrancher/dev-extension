// Which copy of Next up's interrupt-duty flag the toggle shows (home/interrupt-duty.ts). Pure, for
// tests/interrupt-duty.test.mjs.
//
// The flag is the person's dev-api pref `interruptDuty`. A dev-api deployed before it refuses a pref it
// does not know, as it refused `home`, so until the release the toggle keeps the choice in this browser
// instead. Once dev-api holds the pref, the pref wins and the browser's copy is dropped, so the two can
// never disagree for long.

/** The browser's copy, while dev-api cannot keep the pref. */
export const DUTY_LOCAL_KEY = 'dev.interruptDuty';

const DUTY_VALUES = ['on', 'off'];

/**
 * What the toggle shows, from the pref as dev-api has it and this browser's copy: `on`, whether that is
 * the browser's copy (`local`), and whether the browser's copy is spent (`dropLocal`). Never set is off.
 */
export function dutyOf(pref, local) {
  if (DUTY_VALUES.includes(pref)) {
    return { on: pref === 'on', local: false, dropLocal: DUTY_VALUES.includes(local) };
  }
  if (DUTY_VALUES.includes(local)) {
    return { on: local === 'on', local: true, dropLocal: false };
  }

  return { on: false, local: false, dropLocal: false };
}

/**
 * Whether a failed PATCH is a dev-api that does not know the pref yet: the deployed one answers 400
 * "is not a preference", and one from before step 13 has no PATCH route at all (404). Anything else is a
 * real failure, which the toggle reports instead of hiding in the browser.
 */
export function dutyRefused(error) {
  const status = Number(error?.status) || 0;

  return status === 404 || (status === 400 && /not a preference/i.test(String(error?.message || '')));
}
