// Whose Rancher token a workspace may run on (onboarding P3, criterion 22): its own person's, and nobody else's.
//
// A workspace keeps the Rancher token its setup gave it. When it has none that works, dev-api used to try every
// other workspace's token on the node, whoever had made it, so a workspace of one person's could run on a token
// minted for another and act in Rancher as them. Now the only tokens tried are those of the workspaces the same
// person made (the Installation's `dev.rancher.io/owner`), and a token a dashboard mints and hands over, or the
// claim to mint one, is taken only from that person's own page. A workspace with no owner recorded borrows from
// nobody, and since multi-user phase 2 is handed nothing by any page either: its setup waits until the owners
// migration names its owner.
//
// Inlined into server.mjs by gen-dev-api.mjs: every top-level name starts with `wsTokenOwner`.

/**
 * The workspaces whose tokens `workspace` may try: the other workspaces whose owner is its owner. `owners` maps a
 * workspace's name to its owner ('' or absent for none recorded); `dirs` are the workspaces on the node.
 */
export function wsTokenOwnerSources(workspace, dirs, owners) {
  const mine = String(owners?.[workspace] || '');

  if (!mine) {
    return [];
  }

  return (dirs || []).filter((dir) => dir !== workspace && String(owners?.[dir] || '') === mine);
}

/**
 * Whether a page's person may hand a token to `workspace`, or claim the mint of one: only its own person, by the
 * owner the person's principals name (secretOwnerOf). Since multi-user phase 2 a workspace with no owner recorded
 * takes one from nobody: any dashboard's would make it act in Rancher as whoever opened a page first. The owners
 * migration names an owner for each, so after it there are none; a caller who cannot be placed is refused too.
 */
export function wsTokenOwnerMayHand(workspaceOwner, callerOwner) {
  const owner = String(workspaceOwner || '');

  return !!owner && owner === String(callerOwner || '');
}

/** The owner of each workspace, from the Installations' list: `{ <name>: <owner> }`. */
export function wsTokenOwnerMap(instances) {
  const out = {};

  for (const item of instances?.items || []) {
    const name = String(item?.metadata?.name || '');

    if (name) {
      out[name] = String(item?.metadata?.labels?.['dev.rancher.io/owner'] || '');
    }
  }

  return out;
}
