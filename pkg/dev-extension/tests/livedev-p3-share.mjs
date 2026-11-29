// How much of dev-api's shipped bundle live dev's Phase 3 (agents/docs/live-dev/plan.md: the live UIPlugin, decision A)
// added, by the pieces it added whole:
//
//   - live-plugin.mjs as the bundle inlines it: the UIPlugin's name, namespace and version, its endpoint, the body a
//     tab creates, the Role's rules, the state GET /live reports and what dev-api does about it
//     (`LIVE_PLUGIN_NAME` to `livePluginWanted`);
//   - in server.mjs: the read, and the patch or delete that keeps the UIPlugin in line with the slot
//     (`liveSlotPluginRead` to `liveSlotPluginKeep`).
//
// The refactor's tests and Phase 0b's and Phase 1's pin the size dev-api shipped at (tests/b4b-share.mjs says why);
// Phase 3 measures its own out as they did, so those pins keep saying what they were written to say. What it
// changed inside code that was already there is LIVEDEV_P3_SCATTERED: the import, `plugin` on GET /live, the stop's
// and the sweep's and the start's calls, and a line of the OpenAPI document. Not a test file itself.

/** The bytes Phase 3 added inside code that was already there, measured when it was built: 836. Held a little above. */
export const LIVEDEV_P3_SCATTERED = 900;

/** dev-api's bundle size after Phase 1 (0.3.804, `88c1be12`), before Phase 3: the pin its own test holds the rest to. */
export const LIVEDEV_P1_DEV_API = 916_398;

/** The bytes of `src` (dev-api's shipped bundle) that Phase 3's whole pieces are. */
export function livedevP3Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`Phase 3's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const LIVE_PLUGIN_NAME = ', end('function livePluginWanted(')) +
    piece('async function liveSlotPluginRead(', end('async function liveSlotPluginKeep('));
}
