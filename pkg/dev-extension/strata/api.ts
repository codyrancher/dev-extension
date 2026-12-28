/**
 * Strata's REST calls, made to dev-api's `/strata` routes instead of Strata's own server.
 *
 * The same calls and the same shapes as Strata's services/api.ts, minus its sign-in: dev-api is
 * reached through the apiserver's proxy on the dashboard's own session, so there is no token to
 * carry and no 401 to retry.
 */
import { devFetch, clusterBase, DEV_API } from '../api';
import { devApiUrl } from '../http';
import { strataBackupWarning } from './backup-view.mjs';

export interface Note {
  id: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
  deleted: number;
  sort_order: number;
  pinned: number;
  pin_order: number;
  label_ids: string[];
  /** Which text this is, on a note read by itself: a save hands it back as `over`, and is refused over another (409). */
  version?: string;
}

export interface Label {
  id: string;
  name: string;
  color: string;
  parent_id: string | null;
  pinned: number;
  pin_order: number;
  created_at: string;
}

export interface LineLabel {
  id: string;
  note_id: string;
  line_key: string;
  label_id: string;
  line_text: string;
  line_number: number;
  note_title?: string;
}

export interface BackupState {
  repo?: string;
  login?: string;
  repos?: string[];
  checkedAt?: string;
  backedUpAt?: string;
  commit?: string;
  result?: 'committed' | 'unchanged' | 'empty' | 'failed' | 'local' | 'unset';
  /**
   * The notes are kept on this Rancher only (W3). Present, true or false, only from a dev-api that has no default
   * repository: from an older one, `repo` may be `<login>/strata` taken for the person, never chosen by them.
   */
  local?: boolean;
  error?: string;
  running?: boolean;
  dueAt?: string;
}

export interface UploadedImage {
  id: string;
  filename: string;
  width: number;
  height: number;
}

/**
 * Where images live in a note's HTML: Strata's own path, so a note reads the same here as it did
 * there. imageSrc() turns it into an address the browser can load.
 */
export const IMAGE_PATH = '/api/images/';

/**
 * Which of dev-api's stores this browser uses: the person's, or `test` when localStorage says
 * `strata.store=test` - which is how a tester's browser keeps its notes off the person's page and
 * out of their backup. Read once per page load.
 */
export const STRATA_STORE = (() => {
  try {
    return window.localStorage.getItem('strata.store') === 'test' ? 'test' : '';
  } catch {
    return '';
  }
})();

/** A dev-api path for this browser's store. */
function strataPath(path: string): string {
  if (!STRATA_STORE) {
    return devApiUrl(`/strata${ path }`);
  }

  return devApiUrl(`/strata${ path }${ path.includes('?') ? '&' : '?' }store=${ STRATA_STORE }`);
}

function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  return devFetch(strataPath(path), {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    timeoutMs: 60_000,
  }) as Promise<T>;
}

const enc = encodeURIComponent;

/** This Rancher's id as dev-api writes it into a backup: its local cluster's kube-system namespace uid, read once. */
let rancherId = '';

/**
 * Whose notes `repo` holds, before a backup goes there (the fresh-install test, N3): its strata.json as dev-api reads it
 * live from GitHub, and this Rancher's id. The sheet's warning, or '' when the repository is this Rancher's, holds no
 * notes, or could not be read. A dev-api that does not yet read strata.json for a page leaves the sheet without the
 * warning; it still refuses the backup itself, and the sheet shows that refusal.
 */
async function checkBackupRepo(repo: string, state: BackupState | null): Promise<string> {
  if (state?.repo === repo && state?.backedUpAt) {
    return '';
  }
  const [file, ns] = await Promise.all([
    devFetch(devApiUrl(`/github/read?path=${ enc(`/repos/${ repo }/contents/strata.json`) }`), { timeoutMs: 20_000 }).catch(() => null),
    rancherId ? null : devFetch(`${ clusterBase('local') }/api/v1/namespaces/kube-system`, { timeoutMs: 10_000 }).catch(() => null),
  ]);

  rancherId ||= String(ns?.metadata?.uid || '');

  return strataBackupWarning(repo, file, { rancher: rancherId, state });
}

/** dev-api's answer for a note that is not there, as opposed to a path an older dev-api does not have. */
export const NO_SUCH_NOTE = 'No such note.';

const PAUSES_MS = [1000, 2000, 4000, 8000, 15000];

/**
 * A read, tried again while dev-api comes back.
 *
 * The first page load of a new release is what rolls dev-api, so for its first few seconds the
 * old pod answers - and it has no /strata paths at all. Half a minute of patience covers the
 * roll; an answer `final` recognises (a note that really is not there) is not retried, and nor
 * is a refusal (403): someone dev-api will not let read notes is told so at once, not in half a
 * minute (phase1-design.md 5.2).
 */
async function read<T>(get: () => Promise<T>, final: (e: Error) => boolean = () => false): Promise<T> {
  for (let k = 0; ; k++) {
    try {
      return await get();
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (k >= PAUSES_MS.length || e?.status === 403 || final(e)) {
        throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, PAUSES_MS[k]));
    }
  }
}

export const api = {
  getNotes:   () => read(() => call<Note[]>('/notes')),
  getNote:    (id: string) => read(() => call<Note>(`/notes/${ enc(id) }`), (e) => e?.message === NO_SUCH_NOTE),
  /** The note as it is, asked once: a save compares with it, and has its own next try. */
  noteNow:    (id: string) => call<Note>(`/notes/${ enc(id) }`),
  createNote: (data: Partial<Note>) => call<Note>('/notes', 'POST', data),
  updateNote: (id: string, data: Partial<Note>) => call<Note>(`/notes/${ enc(id) }`, 'PUT', data),
  deleteNote: (id: string) => call<void>(`/notes/${ enc(id) }`, 'DELETE'),
  restoreNote: (id: string) => call<Note>(`/notes/${ enc(id) }/restore`, 'POST', {}),

  getLabels:   () => read(() => call<Label[]>('/labels')),
  createLabel: (data: Partial<Label>) => call<Label>('/labels', 'POST', data),
  updateLabel: (id: string, data: Partial<Label>) => call<Label>(`/labels/${ enc(id) }`, 'PUT', data),
  deleteLabel: (id: string) => call<void>(`/labels/${ enc(id) }`, 'DELETE'),

  addNoteLabel:    (noteId: string, labelId: string) => call<unknown>(`/notes/${ enc(noteId) }/labels`, 'POST', { label_id: labelId }),
  removeNoteLabel: (noteId: string, labelId: string) => call<void>(`/notes/${ enc(noteId) }/labels/${ enc(labelId) }`, 'DELETE'),

  getLineLabels: (noteId: string) => read(() => call<LineLabel[]>(`/notes/${ enc(noteId) }/line-labels`)),
  addLineLabel:  (noteId: string, lineKey: string, labelId: string, lineText = '', lineNumber = 0) => call<LineLabel>(
    `/notes/${ enc(noteId) }/line-labels`, 'POST', {
      line_key: lineKey, label_id: labelId, line_text: lineText, line_number: lineNumber
    }),
  removeLineLabel:      (id: string) => call<void>(`/line-labels/${ enc(id) }`, 'DELETE'),
  getLineLabelsByLabel: (labelId: string) => read(() => call<LineLabel[]>(`/labels/${ enc(labelId) }/line-labels`)),

  uploadImage: (noteId: string, image: { filename: string; mimetype: string; data: string; thumbnail: string; width: number; height: number }) => call<UploadedImage>(`/notes/${ enc(noteId) }/images`, 'POST', image),
  deleteImage: (id: string) => call<void>(`/images/${ enc(id) }`, 'DELETE'),

  getBackup: (opts?: { repos?: boolean }) => call<BackupState>(opts?.repos ? '/backup?repos=1' : '/backup'),
  backupNow: (repo?: string) => devFetch(strataPath('/backup'), {
    method:    'POST',
    body:      JSON.stringify(repo ? { repo } : {}),
    timeoutMs: 300_000,
  }) as Promise<BackupState>,
  // Keep the notes on this Rancher only (W3): no repository and no backup until one is chosen. Only for a dev-api that
  // says `local`: an older one takes this POST as Back up now, to the repository it guessed.
  keepLocal: () => devFetch(strataPath('/backup'), { method: 'POST', body: JSON.stringify({ local: true }), timeoutMs: 60_000 }) as Promise<BackupState>,
  checkBackupRepo,

  search: (q?: string, labels?: string) => {
    const params = new URLSearchParams();

    if (q) {
      params.set('q', q);
    }
    if (labels) {
      params.set('labels', labels);
    }

    return read(() => call<Note[]>(`/search?${ params }`));
  },
};

/** The path a note's HTML holds for an image, or its thumbnail. */
export function imagePath(id: string, thumbnail = false): string {
  return `${ IMAGE_PATH }${ id }${ thumbnail ? '/thumbnail' : '' }`;
}

/** An image id out of a src in a note, or null when the src is not one of ours. */
export function extractImageId(src: string): string | null {
  const match = /\/(?:api|strata)\/images\/([^/?"]+)/.exec(src || '');

  return match ? match[1] : null;
}

/** A src from a note's HTML as the browser can load it: ours go to dev-api, anything else is left. */
export function imageSrc(src: string): string {
  if (!src?.startsWith(IMAGE_PATH)) {
    return src;
  }

  return strataPath(`/images/${ src.slice(IMAGE_PATH.length) }`);
}

/**
 * A note's HTML as it is kept: any image address the editor rendered for the browser turned back
 * into Strata's own path, so the stored note does not depend on where dev-api is reached.
 */
export function storedHtml(html: string): string {
  // Both forms a picture may have been drawn with: devApiUrl's moves from the service proxy's to ui-aggregator-api's
  // once this page's reads find the aggregator (P1.3), and one drawn before that may be saved after it.
  const kept = [devApiUrl('/strata/images/'), `${ DEV_API }/strata/images/`].reduce((text, drawn) => text.split(drawn).join(IMAGE_PATH), html);

  return STRATA_STORE ? kept.replace(new RegExp(`(${ IMAGE_PATH }[^"?]+)\\?store=${ STRATA_STORE }`, 'g'), '$1') : kept;
}
