// Whose notes a backup repository holds (the fresh-install tests, W3 and N3 of 2026-12-01). dev-api refuses to write a
// backup over another Rancher's (dev-api/strata-backup.mjs), and the Notes page's sheet says so as soon as the repository
// is picked (strata/backup-view.mjs), from this one rule, so the warning and the refusal can never disagree.
//
// Plain JavaScript with no imports: dev-api inlines it, and the page bundles it.

/**
 * Whether `text`, a repository's strata.json ('' for none), is another Rancher's backup: `rancher` is this one's id (its
 * cluster's kube-system namespace uid), `known` whether this Rancher's own last backup went to that repository. A backup
 * written before strata.json named its Rancher is this one's only when it is known to be. A file that is not a Strata
 * backup is not notes, and says nothing.
 */
export function strataBackupForeign(text, { rancher = '', known = false } = {}) {
  const head = String(text || '').slice(0, 4096);

  if (!/"format":\s*"strata-backup\//.test(head)) {
    return false;
  }
  const owner = (/"rancher":\s*"([^"]*)"/.exec(head) || [])[1] || '';

  return owner ? !(rancher && owner === rancher) : !known;
}
