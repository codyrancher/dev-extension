// How much of dev-api's shipped bundle live dev's Phase 0b (agents/docs/live-dev/plan.md: a new workspace's
// credential helper laid out before its pod, so a private repository clones) added, by the pieces it
// added whole:
//
//   - in workspace-credential.mjs as the bundle inlines it: which workspaces get it, the config, the files
//     and the layout (`CREDENTIAL_TREE_UID` to `credentialLayEarly`);
//   - in server.mjs: `wsCredentialsEarly`, which runs the layout for wsMakeInstallation and says what it did.
//
// The refactor's tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); Phase 0b measures
// its own out as the steps after B4b did, so those pins keep saying what they were written to say. What it
// changed inside code that was already there is LIVEDEV_P0B_SCATTERED: wsMakeInstallation's labels named
// once and its create taking back the tree, the two names imported, and the helper asking the apiserver
// again. Not a test file itself.

/** The bytes Phase 0b added inside code that was already there, measured when it was built: 671. Held a little above. */
export const LIVEDEV_P0B_SCATTERED = 800;

/** dev-api's bundle size at 0.3.802 (`12d43e10`), before Phase 0b: the pin its own test holds the rest to. */
export const LIVEDEV_P0A_DEV_API = 898_276;

/** The bytes of `src` (dev-api's shipped bundle) that Phase 0b's whole pieces are. */
export function livedevP0bShare(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`Phase 0b's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const CREDENTIAL_TREE_UID = ', end('async function credentialLayEarly(')) +
    piece('async function wsCredentialsEarly(', end('async function wsCredentialsEarly('));
}
