// The skills the agents run on, editable from here: read and saved through the in-cluster API
// (dev-api), which keeps edits in a ConfigMap over the shipped seed and can commit them to the
// repository the skills are kept in. Every running workspace lays the edited skill out when dev-api
// rolls the moved seed out, once, whoever saved it and however many tabs are open
// (dev-api/seed-rollout.mjs); a page only watches that happen.
import { devApi } from './reviews';
import { viaMe } from './api';
import { watch } from './events';

export interface SkillSummary {
  name: string;
  description: string;
  overridden: boolean;
  /** How many files the skill carries beside its prose. */
  files: number;
}

/** One file of a skill: its SKILL.md, or a script or manifest beside it. */
export interface SkillFile {
  path: string;
  content: string;
  baked: string;
  overridden: boolean;
}

export interface Skill {
  name: string;
  content: string;
  baked: string;
  overridden: boolean;
  /** Everything in the skill's directory except SKILL.md. See the API's readSkill. */
  files: SkillFile[];
}

/**
 * The skills, and where they come from (onboarding P4): `repo`, `source` (`chosen` is the cluster's skillsRepo,
 * `default` the published chart's), `default` (the chart's, '' for none) and `failure` (why the last read failed
 * while a saved copy is used). `check` reads the repository again now.
 */
export async function listSkills(check = false): Promise<{ skills: SkillSummary[]; version: string; repo?: string; source?: string; default?: string; failure?: string }> {
  return devApi(check ? '/skills?check=1' : '/skills');
}

export async function readSkill(name: string): Promise<Skill> {
  return devApi(`/skills/${ encodeURIComponent(name) }`);
}

/**
 * Save one file of a skill; `path` is its SKILL.md unless something says otherwise. The person's own copy since
 * multi-user phase 2 (P2.13); Save and commit, which changes the skill in its repository for everyone, stays the
 * cluster's route.
 */
export async function saveSkill(name: string, content: string, commit = false, message = '', path = 'SKILL.md'): Promise<{ overridden: boolean; commit: { committed: boolean; url: string } | null; version: string }> {
  const send = (route: string) => devApi(route, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      content, commit, message, path,
    }),
  });

  return commit ? send(`/skills/${ encodeURIComponent(name) }`) : viaMe(`/skills/${ encodeURIComponent(name) }`, send);
}

/** Drop one file's override; the answer carries the seed's new version, for seedRolledOut. */
export async function resetSkill(name: string, path = 'SKILL.md'): Promise<{ version: string }> {
  return viaMe(`/skills/${ encodeURIComponent(name) }/reset`, (route) => devApi(route, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }),
  }));
}

/** Where dev-api's rollout of the last seed that moved has got to. See dev-api/seed-rollout.mjs. */
export interface SeedRollout {
  /** The version last laid out in every running workspace. */
  rolled: string;
  running: boolean;
  /** The version being laid out, while `running`. */
  version: string;
  /** The workspace being prepared now. */
  current: string;
  total: number;
  done: string[];
  failed: { name: string; error: string }[];
}

/** How long a save waits to see its rollout begin: dev-api's lease holder looks at least once a minute. */
const ROLLOUT_START_MS = 90_000;

/**
 * Wait for dev-api to lay `version` out in every running workspace, saying where it has got to as it
 * goes. A save starts it at once; this only watches. Resolves with how it went, or null when it was
 * not seen to start within ROLLOUT_START_MS (a later save may have overtaken it, or dev-api is older
 * than the route) or to finish within `waitMs`: it carries on without the page.
 */
export function seedRolledOut(version: string, onNote?: (note: string) => void, waitMs = 10 * 60_000): Promise<SeedRollout | null> {
  return new Promise((resolve) => {
    let stop: (() => void) | null = null;
    let over = false;
    let seen = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (answer: SeedRollout | null) => {
      if (!over) {
        over = true;
        clearTimeout(timer);
        stop?.();
        resolve(answer);
      }
    };

    timer = setTimeout(() => finish(null), ROLLOUT_START_MS);
    stop = watch('/agent-seed/rollout', (r: SeedRollout | null) => {
      if (r?.running && r.version === version) {
        if (!seen) {
          seen = true;
          clearTimeout(timer);
          timer = setTimeout(() => finish(null), waitMs);
        }
        onNote?.(`updating ${ r.current || 'the workspaces' } (${ Math.min(r.total, r.done.length + r.failed.length + 1) } of ${ r.total })…`);
      } else if (r && !r.running && r.rolled === version) {
        finish(r);
      }
    }, { every: 2_000 });
    if (over) {
      stop();
    }
  });
}

// ── The prompts the rail's buttons send ─────────────────────────────────────────────────────
//
// Each action has a template with `{{ variables }}` in it; what ships is the default, and an
// edit here is kept beside the skills (the same ConfigMap), so it holds for every workspace
// and everyone who opens one.

export async function readPrompts(): Promise<Record<string, string>> {
  return (await devApi('/prompts'))?.prompts || {};
}

export async function savePromptTemplate(key: string, template: string): Promise<void> {
  await viaMe(`/prompts/${ encodeURIComponent(key) }`, (path) => devApi(path, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ template }),
  }));
}

export async function resetPromptTemplate(key: string): Promise<void> {
  await viaMe(`/prompts/${ encodeURIComponent(key) }`, (path) => devApi(path, { method: 'DELETE' }));
}

