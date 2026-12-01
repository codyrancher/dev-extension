// Where the Notes page says the notes go, and what its "Back up your notes?" sheet starts on (the fresh-install test,
// W3). A new Rancher said "Backed up daily to <login>/strata" before anyone chose, and its sheet started on that
// repository, which was the one the person's other Rancher backs up to; "Keep notes on this Rancher only" did not
// stay chosen. Pure, for node tests; StrataBackup.vue and pages/Strata.vue draw what this says.

/** The new repository's name the sheet suggests: a name of its own, so it is not mistaken for any notes already kept. */
export const STRATA_BACKUP_NEW_NAME = 'workbench-notes';

/**
 * How the backup stands: `{ mode, repo }`, mode `github` (a repository chosen), `local` (kept on this Rancher only) or
 * `unset` (nothing chosen yet). `state` is dev-api's GET /strata/backup answer, null before it came; `choice` is the
 * person's `notesBackup` preference ('enabled', 'disabled' or ''), which is all an older dev-api's answer can be told
 * apart with: that one names `<login>/strata` whether or not anyone chose it.
 */
export function strataBackupView(state, choice = '') {
  if (!state || typeof state !== 'object') {
    return { mode: 'unset', repo: '' };
  }
  if (typeof state.local === 'boolean') {
    if (state.local) {
      return { mode: 'local', repo: '' };
    }

    return state.repo ? { mode: 'github', repo: String(state.repo) } : { mode: 'unset', repo: '' };
  }
  if (state.repo && (state.backedUpAt || choice === 'enabled')) {
    return { mode: 'github', repo: String(state.repo) };
  }

  return { mode: choice === 'disabled' ? 'local' : 'unset', repo: '' };
}

/**
 * What the sheet starts on: the choice in use, else a new private repository of the suggested name. Never one of the
 * person's existing repositories picked for them: the first of those was their other Rancher's backup.
 * `{ mode, selected, newName }`, mode `existing`, `create` or `local`; `login` '' when GitHub is not connected.
 */
export function strataBackupPreselect(view, login = '') {
  if (!login || view?.mode === 'local') {
    return { mode: 'local', selected: '', newName: STRATA_BACKUP_NEW_NAME };
  }
  if (view?.mode === 'github' && view.repo) {
    return { mode: 'existing', selected: view.repo, newName: STRATA_BACKUP_NEW_NAME };
  }

  return { mode: 'create', selected: '', newName: STRATA_BACKUP_NEW_NAME };
}

/**
 * `?notes-backup-preview=unset|local` on the Notes page: dev-api's answer drawn as a new Rancher's (nothing chosen) or as
 * notes kept here, for captures of what the owner's Rancher does not show. It changes only what this tab draws.
 */
export function strataBackupPreview(search, state) {
  const id = new URLSearchParams(String(search || '')).get('notes-backup-preview') || '';

  if (id === 'unset') {
    return {
      ...(state || {}), repo: '', local: false, result: undefined, backedUpAt: undefined, commit: undefined, error: '',
    };
  }
  if (id === 'local') {
    return {
      ...(state || {}), repo: '', local: true, result: 'local', backedUpAt: undefined, commit: undefined, error: '',
    };
  }

  return state;
}
