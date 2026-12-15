// Multi-user phase 2, P2.11 (designs/multi-user/phase2-plan.md): a person's own defaults over the cluster's, over what
// shipped. The cluster documents dev-api has always kept (`dev-comment-style`, `dev-agent-defaults`, `dev-actions`,
// the `prompt__`, `skill__` and `file__` keys of `dev-skills`) stay everyone's defaults; a person's own are in their
// private namespace, `dev-u-<id>/defaults` and `dev-u-<id>/skills`, where person-docs copies the adopted person's.
//
// Their own are read only once their record has `docs` in `moved`. Before that, the legacy person's defaults are the
// cluster documents themselves, and anyone else has none of their own yet.
//
// Two ways of laying one over the other, because the documents are saved two ways:
//   - comment-style, agent-defaults and actions are each saved whole, so the person's document, when they have one,
//     is used whole. Laid over the cluster's key by key, an action they removed, or an edit they took back, would come
//     back from the cluster's.
//   - prompts and skill files are one key each, with a reset per key, so the person's keys are laid over the
//     cluster's: a key reset is the cluster's again.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personDefaults` or
// `PERSON_DEFAULTS_`. Everything it reads is handed in (personDefaultsFor's `deps`).

import { commentStyleOf } from '../comment-style.mjs';
import { launchDefaultsOf } from '../launch-options.mjs';
import { personIdNamespace } from '../person-id.mjs';

export const PERSON_DEFAULTS_KINDS = ['comment-style', 'agent-defaults', 'actions', 'prompts'];
/** The person's own documents, `dev-u-<id>/defaults`, one key per kind saved whole. */
export const PERSON_DEFAULTS_MAP = 'defaults';
export const PERSON_DEFAULTS_KEYS = { 'comment-style': 'comment-style.json', 'agent-defaults': 'agent-defaults.json', actions: 'actions.json' };
/** Their prompt and skill overrides, `dev-u-<id>/skills`, keyed as the cluster's `dev-skills` is. */
export const PERSON_DEFAULTS_SKILLS = 'skills';
const PERSON_DEFAULTS_MOVED = 'docs';
/** A skill's other files: flat names only, as server.mjs's SKILL_FILE, so nothing climbs out of the skill's folder. */
const PERSON_DEFAULTS_SKILL_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Whether `person` reads their own defaults: a person scope (person-scope.mjs, `moved(kind)`) or a record (`moved`,
 * a list) whose `moved` has `docs`. Nobody, the legacy person and anyone not finished read the cluster's.
 */
export function personDefaultsOwn(person) {
  if (!personIdNamespace(person?.userId)) {
    return false;
  }

  return typeof person.moved === 'function' ? !!person.moved(PERSON_DEFAULTS_MOVED) : Array.isArray(person.moved) && person.moved.includes(PERSON_DEFAULTS_MOVED);
}

/**
 * A `dev-skills`-shaped ConfigMap's data as overrides: SKILL.md text by skill (`skill__<name>`), other files by
 * `<skill>/<file>` (`file__<name>__<file>`), prompt templates by key (`prompt__<key>`). Anything else is dropped.
 */
export function personDefaultsSkillsOf(data) {
  const skills = {};
  const files = {};
  const prompts = {};

  for (const [key, value] of Object.entries(data && typeof data === 'object' ? data : {})) {
    const skill = /^skill__([a-z0-9-]+)$/.exec(key);
    const file = /^file__([a-z0-9-]+)__(.+)$/.exec(key);
    const prompt = /^prompt__([A-Za-z0-9-]+)$/.exec(key);

    if (typeof value !== 'string') {
      continue;
    }
    if (skill) {
      skills[skill[1]] = value;
    } else if (file && PERSON_DEFAULTS_SKILL_FILE.test(file[2])) {
      files[`${ file[1] }/${ file[2] }`] = value;
    } else if (prompt) {
      prompts[prompt[1]] = value;
    }
  }

  return { skills, files, prompts };
}

/** A stored JSON object, or null for anything else: absent, not JSON, an array, a scalar. */
function personDefaultsDoc(text) {
  try {
    const doc = JSON.parse(String(text ?? ''));

    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : null;
  } catch {
    return null;
  }
}

/** Each kind as its readers take it, from the stored document (null: what shipped). */
const PERSON_DEFAULTS_SHAPE = {
  'comment-style':  (doc) => commentStyleOf(doc),
  'agent-defaults': (doc) => launchDefaultsOf(doc),
  actions:          (doc) => (doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}),
};

/**
 * The resolver. `deps`:
 *   cluster(kind)   the cluster's stored document for comment-style, agent-defaults or actions (null when there is
 *                   none), and for prompts its `{ <key>: template }`; as server.mjs reads each today
 *   clusterSkills() the cluster's skill overrides, `{ skills, files, version }` (server.mjs's skillOverrides)
 *   own(namespace, name)  the ConfigMap `name` in the person's private namespace, or null when it is not there
 */
export function personDefaultsFor(deps) {
  async function ownMap(person, name) {
    return personDefaultsOwn(person) ? deps.own(personIdNamespace(person.userId), name) : null;
  }

  /** The person's value of `kind`: their own, else the cluster's, else what shipped. */
  async function defaultsFor(person, kind) {
    if (!PERSON_DEFAULTS_KINDS.includes(kind)) {
      throw new Error(`defaultsFor: "${ kind }" is not one of ${ PERSON_DEFAULTS_KINDS.join(', ') }.`);
    }
    if (kind === 'prompts') {
      const [cluster, own] = await Promise.all([deps.cluster('prompts'), ownMap(person, PERSON_DEFAULTS_SKILLS)]);

      return { ...(cluster || {}), ...personDefaultsSkillsOf(own?.data).prompts };
    }
    const own = personDefaultsDoc((await ownMap(person, PERSON_DEFAULTS_MAP))?.data?.[PERSON_DEFAULTS_KEYS[kind]]);

    return PERSON_DEFAULTS_SHAPE[kind](own || await deps.cluster(kind));
  }

  /**
   * The skill overrides a person's workspaces are laid out with: the cluster's, then their own over them, key by
   * key. `version` changes when either does, and only theirs when only theirs does, so one person's edit re-prepares
   * their own workspaces and nobody else's.
   */
  async function skillOverridesFor(person) {
    const [cluster, own] = await Promise.all([deps.clusterSkills(), ownMap(person, PERSON_DEFAULTS_SKILLS)]);
    const mine = personDefaultsSkillsOf(own?.data);
    const version = String(cluster?.version || '');

    return {
      skills:  { ...(cluster?.skills || {}), ...mine.skills },
      files:   { ...(cluster?.files || {}), ...mine.files },
      version: own ? `${ version }.${ person.userId }-${ own.metadata?.resourceVersion || '' }` : version,
    };
  }

  return { defaultsFor, skillOverridesFor };
}
