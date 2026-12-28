/**
 * Strata's three stores - notes, labels, labelled lines - as module singletons.
 *
 * Ported from Strata's Pinia stores with their local-first half taken out. There, IndexedDB was
 * the source of truth and a queue synced it to the server in the background; here there is no
 * offline copy and no second device to merge with, so every change is made in memory for the
 * page to show at once and sent to dev-api in order. `serial` is that order: a note's create
 * lands before its first label, and two quick saves of the same note arrive as typed.
 *
 * Each store is `reactive` around refs, which is what Pinia gave the pages: `notes.notes` is the
 * array, not a ref of it, so the templates read as they did.
 */
import { computed, reactive, ref } from 'vue';
import { meNow, readMe } from '../api';
import { api, NO_SUCH_NOTE, STRATA_STORE } from './api';
import type { Label, LineLabel, Note } from './api';
import { NOTE_KEPT_PREFIX, noteCopies, noteSaving } from './note-saving.mjs';

/** What went wrong with the last write, for the pages to say; '' when nothing has. */
export const strataProblem = ref('');

let chain: Promise<unknown> = Promise.resolve();

/** Run writes one after another, in the order they were asked for. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);

  chain = next.catch(() => undefined);

  return next;
}

/** A write in its turn that says when it fails. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = inTurn(work);

  next.then(() => {
    strataProblem.value = '';
  }, (e: Error) => {
    strataProblem.value = e?.message || String(e);
  });

  return next;
}

/** Resolves once every write asked for so far has been answered. */
export function settled(): Promise<unknown> {
  return chain;
}

/** A time as the server writes one: UTC, `YYYY-MM-DD HH:MM:SS`, no zone. */
export function nowStamp(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function once<T>(setup: () => T): () => T {
  let made: T | undefined;

  return () => {
    made ??= setup();

    return made;
  };
}

// ── Notes ────────────────────────────────────────────────────────────────────────────────────

function notesSetup() {
  const notes = ref<Note[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  const searchQuery = ref('');
  const searchLabels = ref('');
  const includeLabels = ref<Set<string>>(new Set());
  const excludeLabels = ref<Set<string>>(new Set());
  const filterUnlabeled = ref(false);
  const lastDeletedNoteId = ref<string | null>(null);
  const searchPending = ref(false);
  /** Every live note, whatever the list is filtered to: the pinned bar and the label tree read this. */
  const all = ref<Note[]>([]);

  const sortedNotes = computed(() => [...notes.value].sort((a, b) => {
    if (b.sort_order !== a.sort_order) {
      return b.sort_order - a.sort_order;
    }

    return b.created_at.localeCompare(a.created_at);
  }));

  const pinnedNotes = computed(() => all.value.filter((n) => n.pinned));

  function rebuildSearchLabels() {
    const parts: string[] = [];

    if (filterUnlabeled.value) {
      parts.push('*none');
    }
    for (const name of includeLabels.value) {
      parts.push(name);
    }
    for (const name of excludeLabels.value) {
      parts.push(`-${ name }`);
    }
    searchLabels.value = parts.join('+');
  }

  function addLabelFilter(name: string) {
    if (!includeLabels.value.has(name)) {
      includeLabels.value.add(name);
      searchQuery.value = '';
      rebuildSearchLabels();
      search();
    }
  }

  function toggleLabelFilter(name: string) {
    if (includeLabels.value.has(name)) {
      includeLabels.value.delete(name);
      excludeLabels.value.add(name);
    } else if (excludeLabels.value.has(name)) {
      excludeLabels.value.delete(name);
    } else {
      includeLabels.value.add(name);
    }
    searchQuery.value = '';
    rebuildSearchLabels();
    search();
  }

  /** Stop filtering on a label, whichever way it was filtering: the Filtering row's ×. */
  function removeLabelFilter(name: string) {
    includeLabels.value.delete(name);
    excludeLabels.value.delete(name);
    rebuildSearchLabels();
    search();
  }

  function toggleUnlabeled() {
    filterUnlabeled.value = !filterUnlabeled.value;
    rebuildSearchLabels();
    search();
  }

  function clearFilters() {
    searchQuery.value = '';
    searchLabels.value = '';
    includeLabels.value.clear();
    excludeLabels.value.clear();
    filterUnlabeled.value = false;
    searches++;
    fetchNotes();
  }

  function getLabelFilterState(name: string): 'include' | 'exclude' | 'none' {
    if (includeLabels.value.has(name)) {
      return 'include';
    }
    if (excludeLabels.value.has(name)) {
      return 'exclude';
    }

    return 'none';
  }

  const filtering = () => !!(searchQuery.value.trim() || searchLabels.value);

  /** Which search is the latest: one answered after it, or after the filters were cleared, is not drawn. */
  let searches = 0;

  async function fetchNotes() {
    loading.value = true;
    try {
      // After any write still on its way, so a list read now does not undo an edit just made.
      await settled();
      const fresh = await api.getNotes();

      all.value = fresh;
      if (!filtering()) {
        // A list of its own: a note made or restored is added to each.
        notes.value = [...fresh];
      }
      loaded.value = true;
      strataProblem.value = '';
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      strataProblem.value = e?.message || String(e);
    } finally {
      loading.value = false;
      searchPending.value = false;
    }
  }

  /** The same note in both lists: the one shown and the one everything else reads. */
  function eachCopy(id: string, change: (note: Note) => void) {
    for (const list of [notes.value, all.value]) {
      const note = list.find((n) => n.id === id);

      if (note) {
        change(note);
      }
    }
  }

  async function createNote(data: Partial<Note> = {}) {
    const now = nowStamp();
    const note: Note = {
      id:         data.id || crypto.randomUUID(),
      title:      data.title || '',
      content:    data.content || '',
      created_at: now,
      updated_at: now,
      deleted:    0,
      sort_order: data.sort_order || 0,
      pinned:     0,
      pin_order:  0,
      label_ids:  [],
    };

    notes.value.unshift(note);
    all.value.unshift({ ...note });
    await serial(() => api.createNote(note));

    return note;
  }

  async function deleteNote(id: string) {
    notes.value = notes.value.filter((n) => n.id !== id);
    all.value = all.value.filter((n) => n.id !== id);
    await serial(() => api.deleteNote(id));
  }

  /** Asked of dev-api whatever this page lists, where a note deleted elsewhere still is; it is in each list once after. */
  async function restoreNote(id: string) {
    const restored = await serial(() => api.restoreNote(id));

    if (restored) {
      upsert(restored);
      if (!notes.value.some((n) => n.id === id)) {
        notes.value.unshift({ ...restored, label_ids: [...restored.label_ids] });
      }
    }

    return restored;
  }

  async function togglePin(id: string) {
    const note = getNoteById(id);

    if (!note) {
      return;
    }
    const pinned = note.pinned ? 0 : 1;

    eachCopy(id, (n) => {
      n.pinned = pinned;
    });
    await serial(() => api.updateNote(id, { pinned }));
  }

  /** Change a note's labels in memory, in both lists. */
  function setNoteLabels(id: string, labelIds: string[]) {
    eachCopy(id, (n) => {
      n.label_ids = [...labelIds];
    });
  }

  async function addNoteLabel(id: string, labelId: string) {
    const note = getNoteById(id);

    if (note && !note.label_ids.includes(labelId)) {
      setNoteLabels(id, [...note.label_ids, labelId]);
    }
    await serial(() => api.addNoteLabel(id, labelId));
  }

  async function removeNoteLabel(id: string, labelId: string) {
    const note = getNoteById(id);

    if (note) {
      setNoteLabels(id, note.label_ids.filter((l) => l !== labelId));
    }
    await serial(() => api.removeNoteLabel(id, labelId));
  }

  async function setPinOrder(id: string, order: number) {
    eachCopy(id, (n) => {
      n.pin_order = order;
    });
    await serial(() => api.updateNote(id, { pin_order: order }));
  }

  async function search() {
    const mine = ++searches;

    if (!filtering()) {
      return fetchNotes();
    }
    loading.value = true;
    try {
      // After any write still on its way, as the whole list is read.
      await settled();
      const found = await api.search(searchQuery.value.trim() || undefined, searchLabels.value || undefined);

      if (mine === searches) {
        notes.value = found;
      }
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (mine === searches) {
        strataProblem.value = e?.message || String(e);
      }
    } finally {
      if (mine === searches) {
        loading.value = false;
        searchPending.value = false;
      }
    }
  }

  /** Put a note read on its own into both lists, replacing what was there; one deleted elsewhere leaves them. */
  function upsert(fresh: Note) {
    for (const list of [notes.value, all.value]) {
      const at = list.findIndex((n) => n.id === fresh.id);
      const copy = fresh.deleted ? [] : [{ ...fresh, label_ids: [...fresh.label_ids] }];

      if (at >= 0) {
        list.splice(at, 1, ...copy);
      } else if (list === all.value) {
        list.unshift(...copy);
      }
    }
  }

  /** What note-saving.mjs calls a save of the note `id`, shown in the lists as it goes. */
  function textCalls(id: string) {
    /** A note just made: in the list shown too, unless that is what a search found. */
    const list = (made: Note) => {
      upsert(made);
      if (!filtering() && !notes.value.some((n) => n.id === made.id)) {
        notes.value.unshift({ ...made, label_ids: [...made.label_ids] });
      }
    };

    const read = (which: string) => api.noteNow(which).catch((e) => {
      if (e?.message === NO_SUCH_NOTE) {
        return null;
      }
      throw e;
    });

    return {
      read: () => read(id),
      async create(text: NoteText) {
        list(await api.createNote({ id, ...text }));
      },
      async write(text: NoteText, over?: string) {
        eachCopy(id, (note) => Object.assign(note, text, { updated_at: nowStamp() }));
        await api.updateNote(id, { ...text, ...(over ? { over } : {}) });
      },
      async keepOther(text: NoteText, as = '') {
        // Two pages may keep the same one, or one page twice: made once, never over what has been typed in it since.
        const other = (as && await read(as)) || await api.createNote({ id: as || crypto.randomUUID(), title: `${ text.title || 'Untitled' } (other version)`, content: text.content });

        list(other);

        return other;
      },
    };
  }

  function getNoteById(id: string): Note | undefined {
    return all.value.find((n) => n.id === id) || notes.value.find((n) => n.id === id);
  }

  return {
    notes,
    all,
    loading,
    loaded,
    searchQuery,
    searchLabels,
    includeLabels,
    excludeLabels,
    filterUnlabeled,
    sortedNotes,
    pinnedNotes,
    lastDeletedNoteId,
    searchPending,
    fetchNotes,
    createNote,
    deleteNote,
    restoreNote,
    search,
    getNoteById,
    addLabelFilter,
    toggleLabelFilter,
    removeLabelFilter,
    toggleUnlabeled,
    clearFilters,
    getLabelFilterState,
    rebuildSearchLabels,
    togglePin,
    addNoteLabel,
    removeNoteLabel,
    setNoteLabels,
    setPinOrder,
    upsert,
    textCalls,
  };
}

export const useNotesStore = once(() => reactive(notesSetup()));

// ── Labels ───────────────────────────────────────────────────────────────────────────────────

function labelsSetup() {
  const labels = ref<Label[]>([]);
  const loading = ref(false);
  const loaded = ref(false);

  const pinnedLabels = computed(() => labels.value.filter((l) => l.pinned));

  function getChildren(parentId: string): Label[] {
    return labels.value.filter((l) => l.parent_id === parentId);
  }

  function getLabelById(id: string): Label | undefined {
    return labels.value.find((l) => l.id === id);
  }

  async function fetchLabels() {
    loading.value = true;
    try {
      labels.value = await api.getLabels();
      loaded.value = true;
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      strataProblem.value = e?.message || String(e);
    } finally {
      loading.value = false;
    }
  }

  async function createLabel(data: Partial<Label>) {
    const label: Label = {
      id:         data.id || crypto.randomUUID(),
      name:       data.name || '',
      color:      data.color || '#f472b6',
      parent_id:  data.parent_id || null,
      pinned:     0,
      pin_order:  0,
      created_at: nowStamp(),
    };

    labels.value.push(label);
    await serial(() => api.createLabel(label));

    return label;
  }

  async function updateLabel(id: string, data: Partial<Label>) {
    const label = getLabelById(id);

    if (label) {
      Object.assign(label, data);
    }
    await serial(() => api.updateLabel(id, data));

    return getLabelById(id);
  }

  async function deleteLabel(id: string) {
    labels.value = labels.value.filter((l) => l.id !== id);
    for (const child of labels.value.filter((l) => l.parent_id === id)) {
      child.parent_id = null;
    }
    const notes = useNotesStore();

    for (const list of [notes.notes, notes.all]) {
      for (const note of list) {
        if (note.label_ids.includes(id)) {
          note.label_ids = note.label_ids.filter((l) => l !== id);
        }
      }
    }
    const lines = useLineLabelsStore();

    lines.lineLabels = lines.lineLabels.filter((ll) => ll.label_id !== id);
    await serial(() => api.deleteLabel(id));
  }

  async function togglePin(id: string) {
    const label = getLabelById(id);

    if (!label) {
      return;
    }
    label.pinned = label.pinned ? 0 : 1;
    const pinned = label.pinned;

    await serial(() => api.updateLabel(id, { pinned }));
  }

  async function setPinOrder(id: string, order: number) {
    const label = getLabelById(id);

    if (label) {
      label.pin_order = order;
    }
    await serial(() => api.updateLabel(id, { pin_order: order }));
  }

  return {
    labels,
    loading,
    loaded,
    pinnedLabels,
    getChildren,
    getLabelById,
    fetchLabels,
    createLabel,
    updateLabel,
    deleteLabel,
    togglePin,
    setPinOrder,
  };
}

export const useLabelsStore = once(() => reactive(labelsSetup()));

// ── Line labels ──────────────────────────────────────────────────────────────────────────────

function lineLabelsSetup() {
  const lineLabels = ref<LineLabel[]>([]);

  function forNote(noteId: string): LineLabel[] {
    return lineLabels.value.filter((ll) => ll.note_id === noteId);
  }

  function forLabel(labelId: string): LineLabel[] {
    return lineLabels.value.filter((ll) => ll.label_id === labelId);
  }

  /** Replace the records `scope` picks out with `fresh`, keeping what was known about survivors (note_title). */
  function replaceScope(scope: (ll: LineLabel) => boolean, fresh: LineLabel[]) {
    const existing = new Map(lineLabels.value.map((ll) => [ll.id, ll]));

    lineLabels.value = [
      ...lineLabels.value.filter((ll) => !scope(ll)),
      ...fresh.map((ll) => ({ ...existing.get(ll.id), ...ll })),
    ];
  }

  async function fetchForNote(noteId: string) {
    try {
      replaceScope((ll) => ll.note_id === noteId, await api.getLineLabels(noteId));
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      strataProblem.value = e?.message || String(e);
    }
  }

  async function fetchForLabel(labelId: string) {
    try {
      replaceScope((ll) => ll.label_id === labelId, await api.getLineLabelsByLabel(labelId));
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      strataProblem.value = e?.message || String(e);
    }
  }

  async function add(noteId: string, lineKey: string, labelId: string, lineText = '', lineNumber = 0) {
    const record: LineLabel = {
      id:          crypto.randomUUID(),
      note_id:     noteId,
      line_key:    lineKey,
      label_id:    labelId,
      line_text:   lineText,
      line_number: lineNumber,
    };

    lineLabels.value.push(record);
    // The server picks its own id; the record takes it so a later remove names the right one.
    const saved = await serial(() => api.addLineLabel(noteId, lineKey, labelId, lineText, lineNumber));
    // Onto the record itself even when it has left the list: a remove made meanwhile holds it.
    const local = lineLabels.value.find((ll) => ll.id === record.id) || record;

    if (saved) {
      Object.assign(local, saved);
    }

    return record;
  }

  async function remove(id: string) {
    const record = lineLabels.value.find((ll) => ll.id === id);

    lineLabels.value = lineLabels.value.filter((ll) => ll.id !== id);
    // Read the id when the call is made: an add still in flight may be about to rename it.
    await serial(() => api.removeLineLabel(record?.id || id));
  }

  return {
    lineLabels,
    forNote,
    forLabel,
    fetchForNote,
    fetchForLabel,
    add,
    remove,
  };
}

export const useLineLabelsStore = once(() => reactive(lineLabelsSetup()));

// ── A note's text ────────────────────────────────────────────────────────────────────────────

/** A note's saving as its page draws it. */
export interface NoteSavingState {
  /** The note is made. */
  exists: boolean;
  deleted: boolean;
  /** Why the last save failed, while it is being tried again. */
  problem: string;
  /** The note that keeps a version written elsewhere, when one was found under this page's text. */
  other: Note | null;
  /** Counts the times there is something to look at again for (`refresh`). */
  look: number;
}

type NoteText = { title: string; content: string };

const savings = new Map<string, ReturnType<typeof noteSaving>>();

/** The copies of unsaved notes this browser keeps for the signed-in person; none while it is not known who that is. */
async function ownCopies() {
  const owner = (await readMe())?.owner || '';
  let store: Storage | null = null;

  try {
    store = meNow.known ? window.localStorage : null;
  } catch { /* a browser that keeps nothing */ }

  return noteCopies(store, `${ NOTE_KEPT_PREFIX }${ STRATA_STORE }.${ owner }.`);
}

/** As the tab closes: what is not saved is left for the next page, and what this browser could not keep is asked about. */
const watchLeaving = once(() => {
  window.addEventListener('pagehide', () => savings.forEach((its) => its.leave()));
  window.addEventListener('beforeunload', (e) => {
    if ([...savings.values()].some((its) => its.atRisk())) {
      e.preventDefault();
    }
  });

  return true;
});

/** The saving of the note `id`: the one still sending it from a page that has gone, else a new one. */
export async function savingOf(id: string): Promise<ReturnType<typeof noteSaving>> {
  const copies = await ownCopies();
  const held = savings.get(id);

  watchLeaving();
  if (held?.unsent()) {
    return held;
  }
  const state = reactive<NoteSavingState>({
    exists: false, deleted: false, problem: '', other: null, look: 0,
  });
  const made = noteSaving({
    id, state, copies, queue: inTurn, ...useNotesStore().textCalls(id),
  });

  savings.set(id, made);

  return made;
}

/** Send what a page that has gone could not: a tab closed while offline, or before its last save. */
export async function sendKept(): Promise<void> {
  for (const id of (await ownCopies()).left()) {
    (await savingOf(id)).save();
  }
}

/** Notes and labels read, once per visit unless `fresh`: what every Strata page starts from. */
export async function loadStrata(fresh = false): Promise<void> {
  const notes = useNotesStore();
  const labels = useLabelsStore();

  await sendKept();
  await Promise.all([
    fresh || !notes.loaded ? notes.fetchNotes() : null,
    fresh || !labels.loaded ? labels.fetchLabels() : null,
  ]);
}
