/**
 * Edit actions (components/actions/EditActionsModal.vue): the draft a person changes before Save, and what the modal
 * draws from it. Pure, for tests/edit-actions.test.mjs. Nothing here is kept until Save writes `draftDoc(draft)`.
 *
 * The draft is `{ context, sel, edited, custom, contexts }`: this context's button in menu order, and the edits and
 * the person's own actions as they will be kept (an edit of a shipped action changes it everywhere it is used).
 */
import {
  ACTION_CONTEXTS, ACTION_KIND_LABELS, ACTION_PLACEHOLDERS, SHIPPED_ACTIONS, actionOf, allActions, addReason, missingIn,
  normalizeActionsDoc, selectionOf, whereUsed, fillTemplate, actionToken, shortValue,
} from './action-registry.mjs';

const copy = (value) => JSON.parse(JSON.stringify(value || {}));

/** A draft of `doc` for the button of `contextId`. */
export function editDraft(doc, contextId) {
  const d = normalizeActionsDoc(doc);

  return {
    context: contextId, sel: selectionOf(contextId, d), edited: copy(d.edited), custom: copy(d.custom), contexts: copy(d.contexts),
  };
}

/** The document a draft keeps, with this context's button as drafted. */
export function draftDoc(draft) {
  return normalizeActionsDoc({
    contexts: { ...draft.contexts, [draft.context]: [...draft.sel] }, edited: draft.edited, custom: draft.custom,
  });
}

/** The document as drafted, for reading actions out of it. */
const docOf = (draft) => ({ edited: draft.edited, custom: draft.custom, contexts: draft.contexts });

/** Which of the button's actions would be its face: the place's own pick when it is on it, else the first. */
export function draftFace(draft, prefer = []) {
  return [...prefer, ...(ACTION_CONTEXTS[draft.context]?.offers || [])].find((id) => draft.sel.includes(id)) || draft.sel[0] || '';
}

/** One line under an action: what it is, or why it could not run here. */
export function actionNote(action, contextId) {
  const missing = missingIn(action, contextId);

  if (missing.length) {
    return `uses ${ missing.map(actionToken).join(', ') }, which is not here`;
  }
  if (action.custom) {
    return 'your action';
  }
  if (action.edited) {
    return 'edited';
  }

  return action.kind === 'builtin' ? `built in · ${ action.does }` : ACTION_KIND_LABELS[action.kind].toLowerCase();
}

/** "On this button": the drafted actions in menu order, each with its label as it reads here. */
export function draftRows(draft, vars = {}, prefer = []) {
  const doc = docOf(draft);
  const face = draftFace(draft, prefer);

  return draft.sel.map((id, i) => {
    const action = actionOf(id, doc);

    return action ? {
      id, label: fillTemplate(action.label, vars), note: actionNote(action, draft.context), kind: action.kind, kindLabel: ACTION_KIND_LABELS[action.kind], isFace: id === face, first: i === 0, last: i === draft.sel.length - 1,
    } : null;
  }).filter(Boolean);
}

/**
 * "All actions": every action there is, matching `query` in its name, prompt, script, what it does, where it is used
 * or its kind, each with whether it can go on this button and, when it cannot, why.
 */
export function libraryRows(draft, query = '') {
  const doc = docOf(draft);
  const words = String(query || '').trim().toLowerCase();

  return allActions(doc).map((action) => {
    const where = whereUsed(action, doc);
    const reason = addReason(action, draft.context, doc);
    const added = draft.sel.includes(action.id);

    return {
      id: action.id, label: action.label, where, kind: action.kind, kindLabel: ACTION_KIND_LABELS[action.kind], reason, added, canAdd: !reason && !added, search: [action.label, action.body, action.does, where, ACTION_KIND_LABELS[action.kind]].join(' ').toLowerCase(),
    };
  }).filter((row) => !words || row.search.includes(words));
}

/** The action at `i` moved by `by` (-1 up, 1 down); the draft unchanged at either end. */
export function moveIn(draft, i, by) {
  const j = i + by;

  if (i < 0 || j < 0 || j >= draft.sel.length) {
    return draft;
  }
  const sel = [...draft.sel];

  [sel[i], sel[j]] = [sel[j], sel[i]];

  return { ...draft, sel };
}

export function removeFrom(draft, id) {
  return { ...draft, sel: draft.sel.filter((one) => one !== id) };
}

/** On the button, last, when it can be there and is not yet. */
export function addTo(draft, id) {
  const action = actionOf(id, docOf(draft));

  if (!action || draft.sel.includes(id) || addReason(action, draft.context, docOf(draft))) {
    return draft;
  }

  return { ...draft, sel: [...draft.sel, id] };
}

/**
 * A copy of `id` as the person's own, `<id>-copy-<n>`, put on this button when it can be: the way to change an
 * action for one place only. Answers the draft and the copy's id.
 */
export function cloneIn(draft, id) {
  const action = actionOf(id, docOf(draft));

  if (!action) {
    return { draft, id: '' };
  }
  const root = String(action.custom ? (action.from || id) : id).replace(/-copy-\d+$/, '');
  let n = 1;

  while (draft.custom[`${ root }-copy-${ n }`] || SHIPPED_ACTIONS[`${ root }-copy-${ n }`]) {
    n++;
  }
  const clone = `${ root }-copy-${ n }`;
  const custom = {
    ...draft.custom,
    [clone]: {
      label: `${ action.label } (copy)`, kind: action.kind, body: action.body || '', from: id,
    },
  };
  const next = { ...draft, custom };

  return { draft: addTo(next, clone), id: clone };
}

/**
 * Change `id`'s label, kind or words. One of the person's own changes in place; a shipped one keeps only what
 * differs from what shipped, so an edit put back by hand is no edit at all. A built-in action's label alone.
 */
export function editIn(draft, id, patch = {}) {
  const shipped = SHIPPED_ACTIONS[id];
  const allowed = Object.fromEntries(Object.entries(patch).filter(([key, value]) => ['label', 'kind', 'body'].includes(key) && typeof value === 'string'));

  if (draft.custom[id]) {
    const mine = { ...draft.custom[id], ...allowed };

    if (mine.kind === 'builtin' || draft.custom[id].kind === 'builtin') {
      mine.kind = draft.custom[id].kind;
      mine.body = draft.custom[id].body;
    }

    return { ...draft, custom: { ...draft.custom, [id]: mine } };
  }
  if (!shipped) {
    return draft;
  }
  const merged = { ...(draft.edited[id] || {}), ...allowed };

  if (shipped.kind === 'builtin') {
    delete merged.kind;
    delete merged.body;
  }
  if (merged.kind === 'builtin') {
    delete merged.kind;
  }
  for (const key of ['label', 'kind', 'body']) {
    if (merged[key] === shipped[key]) {
      delete merged[key];
    }
  }
  const edited = { ...draft.edited };

  if (Object.keys(merged).length) {
    edited[id] = merged;
  } else {
    delete edited[id];
  }

  return { ...draft, edited };
}

/** A shipped action back as it shipped. */
export function resetIn(draft, id) {
  const edited = { ...draft.edited };

  delete edited[id];

  return { ...draft, edited };
}

/** The placeholders here, with their values now: the chips a click puts into the label or the words. */
export function chipsOf(contextId, vars = {}) {
  const ctx = ACTION_CONTEXTS[contextId];

  return (ctx?.vars || []).map((name) => ({
    name, token: actionToken(name), value: shortValue(vars[name] ?? ''), about: ACTION_PLACEHOLDERS[name] || '',
  }));
}

/** `{{ name }}` put into `text` at `at` (its end when unknown), a space either side where words would touch. */
export function insertToken(text, name, at = -1) {
  const now = String(text || '');
  const where = at >= 0 && at <= now.length ? at : now.length;
  const before = now.slice(0, where);
  const after = now.slice(where);
  const token = actionToken(name);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';

  return { text: `${ before }${ lead }${ token }${ trail }${ after }`, at: before.length + lead.length + token.length };
}

/** The editor's view of `id`: its fields, what it says about where it applies, and its preview with this place's values. */
export function editorOf(draft, id, vars = {}) {
  const doc = docOf(draft);
  const action = actionOf(id, doc);

  if (!action) {
    return null;
  }
  const missing = missingIn(action, draft.context);
  const shipped = !action.custom;

  return {
    id,
    label:        action.label,
    kind:         action.kind,
    body:         action.body || '',
    does:         action.does || '',
    builtin:      action.kind === 'builtin',
    shipped,
    canReset:     shipped && !!draft.edited[id],
    scope:        shipped ? 'Changes it everywhere it is used. Clone it to change it only here.' : 'Your own action.',
    bodyLabel:    action.kind === 'script' ? 'Script' : 'Prompt',
    missing:      missing.length ? `${ missing.map(actionToken).join(', ') } ${ missing.length === 1 ? 'is' : 'are' } not available here, so this action cannot run on this button.` : '',
    previewLabel: fillTemplate(action.label, vars),
    previewBody:  action.kind === 'builtin' ? action.does || '' : fillTemplate(action.body, vars),
  };
}
