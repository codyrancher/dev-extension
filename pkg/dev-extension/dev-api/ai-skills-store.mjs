// AI skills repository fetch/snapshot/cache, workspace seed assembly, and ConfigMap overrides.
// Extracted from dev-api/server.mjs so it can be unit-tested and bundled cleanly via server-bundle.mjs.

import zlibAiSkills from 'node:zlib';
import {
  devSettings, devSettingsMissing, devSettingsSkills, devSettingsSkillsDefault, DEV_SETTINGS_PLUGIN,
} from '../dev-settings.mjs';
import { automationRepoParse } from './automation-repo.mjs';
import { k8sUpsertConfigMap } from './k8s-upsert.mjs';

export const SKILLS_MAP = process.env.DEV_SKILLS_MAP || 'dev-skills';
export const AI_SKILLS_REF = process.env.DEV_AI_SKILLS_REF || 'main';
export const AI_SKILLS_ROOT = process.env.DEV_AI_SKILLS_ROOT || 'rancher-dashboard';
export const AI_SKILLS_SNAPSHOT = 'dev-ai-skills';
export const AI_SKILLS_CHECK_MS = 60_000;
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,60}$/;
/**
 * A file of a skill that is not its SKILL.md: a script, a template, a manifest.
 *
 * Flat names only: no directory separators, and nothing that could climb out of the skill's own
 * folder. Everything in the repository is flat, and a ConfigMap key cannot hold a slash anyway.
 */
export const SKILL_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The one seed key this extension ships. Every other key is the repository's. */
export const SHIPPED_KEY = 'CLAUDE.dev.md';

/** The seed keys the repository owns. The extension's own seed must not carry any of these. */
export function repoOwnsKey(key) {
  return key !== SHIPPED_KEY;
}

/** Where a path in the repository lands in the seed, or null for a file that is not the seed's. */
export function seedKeyFor(repoPath, root = AI_SKILLS_ROOT) {
  if (!repoPath.startsWith(`${ root }/`)) {
    return null;
  }
  const rel = repoPath.slice(root.length + 1);

  if (rel.startsWith('.claude/skills/') || rel.startsWith('.claude/rules/')) {
    return rel.slice('.claude/'.length);
  }

  // The workspace's scripts, under seed/ there and at the seed's root here: seed/bin/x is bin/x.
  if (rel.startsWith('seed/')) {
    const key = rel.slice('seed/'.length);

    return key && key !== SHIPPED_KEY ? key : null;
  }

  return rel === 'CLAUDE.md' ? rel : null;
}

/**
 * A GitHub tarball as { path: text }, paths without the "<owner>-<repo>-<sha>/" GitHub puts first.
 * POSIX tar: 512-byte headers, ustar's name prefix, and the pax records GitHub uses for long paths.
 */
export function untar(tgz) {
  const buf = zlibAiSkills.gunzipSync(tgz);
  const text = (b, start, length) => {
    const field = b.subarray(start, start + length);
    const nul = field.indexOf(0);

    return field.subarray(0, nul < 0 ? length : nul).toString('utf8');
  };
  const files = {};
  let offset = 0;
  let paxPath = null;

  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);

    if (header.every((b) => b === 0)) {
      break;
    }
    const size = parseInt(text(header, 124, 12).trim() || '0', 8);
    const type = header[156] ? String.fromCharCode(header[156]) : '0';
    const prefix = text(header, 257, 5) === 'ustar' ? text(header, 345, 155) : '';
    const body = buf.subarray(offset + 512, offset + 512 + size);

    offset += 512 + Math.ceil(size / 512) * 512;

    if (type === 'x') {
      paxPath = (/(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8')) || [])[1] || null;
      continue;
    }
    if (type !== '0') {
      paxPath = null;
      continue;
    }
    const name = paxPath || (prefix ? `${ prefix }/${ text(header, 0, 100) }` : text(header, 0, 100));

    paxPath = null;
    files[name.replace(/^[^/]+\//, '')] = body.toString('utf8');
  }

  return files;
}

export function fnv(text) {
  let h = 2166136261;

  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }

  return (h >>> 0).toString(16);
}

/** Where one file's override is kept. SKILL.md keeps the key it has always had. */
export function overrideKey(name, path) {
  return path === 'SKILL.md' ? `skill__${ name }` : `file__${ name }__${ path }`;
}

export function skillDescription(text) {
  const front = /^---\n([\s\S]*?)\n---/.exec(text || '');
  const line = front && /^description:\s*(.+)$/m.exec(front[1]);

  return line ? line[1].trim().slice(0, 300) : '';
}

/** The names of one skill's supporting files: what the repository ships, plus anything edited here. */
export function skillFileNames(name, seed, overrides) {
  const found = new Set();

  for (const key of Object.keys(seed)) {
    const m = new RegExp(`^skills/${ name }/(.+)$`).exec(key);

    if (m && m[1] !== 'SKILL.md' && SKILL_FILE.test(m[1])) {
      found.add(m[1]);
    }
  }
  for (const key of Object.keys(overrides)) {
    const m = new RegExp(`^${ name }/(.+)$`).exec(key);

    if (m && m[1] !== 'SKILL.md') {
      found.add(m[1]);
    }
  }

  return [...found].sort();
}

/** Whether GitHub refused this person the repository, or they have no token: theirs to fix, so no kept copy stands in. */
export function aiSkillsUnreadable(e) {
  return [401, 403, 404].includes(e?.github) || /No GitHub token/i.test(String(e?.message || ''));
}

/** AI skills repository, seed assembly, and override ConfigMap store. */
export function aiSkillsStoreFor({
  k8s,
  namespace,
  failure,
  githubRaw,
  githubOwner,
  ghRest,
  bakedSeed,
  skillOverridesFor,
  defaultsPerson,
  routeGuardCaller,
  peopleAgent,
  skillsMap = SKILLS_MAP,
  ref = AI_SKILLS_REF,
  root = AI_SKILLS_ROOT,
  snapshotName = AI_SKILLS_SNAPSHOT,
  checkMs = AI_SKILLS_CHECK_MS,
  k8sUpsertConfigMapFn = k8sUpsertConfigMap,
  devSettingsFn = devSettings,
  untarFn = untar,
  initialDefaultRepo = '',
  now = () => Date.now(),
  log = console.log,
  logError = console.error,
}) {
  /** The default the published chart put on Dev's UIPlugin (dev-settings.mjs), read with the settings; '' for none. */
  let aiSkillsDefaultRepo = initialDefaultRepo;
  /** Each owner's read (aiSkillsFiles), `{ sha, files, automations, checkedAt, source, failure }`, and the one under way. */
  const aiSkillsHeld = new Map();
  const aiSkillsInFlight = new Map();
  /** A commit's files, whoever read them: the same for anyone whose own token resolves that sha. */
  const aiSkillsShas = new Map();
  /** The copy kept in the ConfigMap, read once (undefined until then). */
  let aiSkillsSaved;
  let bakedVersion = '';

  async function aiSkillsDefaultRefresh() {
    const plugin = await k8s(`/apis/catalog.cattle.io/v1/namespaces/${ DEV_SETTINGS_PLUGIN.namespace }/uiplugins/${ DEV_SETTINGS_PLUGIN.name }`).catch((e) => (e.status === 404 ? null : undefined));

    if (plugin !== undefined) {
      aiSkillsDefaultRepo = devSettingsSkillsDefault(plugin);
    }
  }

  /** The skills repository in use: the cluster's choice (DEV_AI_SKILLS_REPO, then `skillsRepo`), else the default. */
  function aiSkillsRepo() {
    return devSettingsSkills(devSettingsFn(), aiSkillsDefaultRepo).repo;
  }

  /** The repository, or a 409 that names the setting: there is no default repository of skills. */
  function aiSkillsRepoOrRefuse() {
    if (!aiSkillsRepo()) {
      throw failure(409, `No skills repository is set: ${ devSettingsMissing('skillsRepo') }`);
    }

    return aiSkillsRepo();
  }

  async function aiSkillsSnapshot() {
    try {
      const map = await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ snapshotName }`);
      const snapshot = JSON.parse(zlibAiSkills.gunzipSync(Buffer.from(map.data['snapshot.json.gz.b64'], 'base64')).toString('utf8'));

      // A copy kept by a release that still shipped the scripts itself has no layout step in it,
      // and one of this extension's own keys; a copy from before automations moved here has no
      // `automations` field. Fetch fresh in either case.
      return snapshot?.files?.['layout.mjs'] && !(SHIPPED_KEY in snapshot.files) && snapshot.automations ? snapshot : null;
    } catch {
      return null;
    }
  }

  async function saveAiSkillsSnapshot(snapshot) {
    await k8sUpsertConfigMapFn(k8s, {
      namespace,
      name:   snapshotName,
      data:   { 'snapshot.json.gz.b64': zlibAiSkills.gzipSync(Buffer.from(JSON.stringify(snapshot))).toString('base64') },
      labels: { 'dev.rancher.io/kind': 'ai-skills' },
    });
  }

  /** `repo`'s files at AI_SKILLS_REF's commit, as `owner`: the head with their token, the tarball only for a sha not read here yet. */
  async function aiSkillsCommit(repo, owner) {
    const refused = (what) => (e) => {
      throw e.github ? Object.assign(failure(502, `GitHub ${ what }: ${ e.github }`), { github: e.github }) : e;
    };
    const head = await githubRaw(`/repos/${ repo }/commits/${ encodeURIComponent(ref) }`, 'application/vnd.github.sha', { owner })
      .catch(refused(`could not resolve ${ repo }@${ ref }`));
    const sha = (await head.text()).trim();

    if (aiSkillsSaved === undefined) {
      aiSkillsSaved = await aiSkillsSnapshot();
    }
    const known = aiSkillsShas.get(sha) || (aiSkillsSaved?.sha === sha ? aiSkillsSaved : null);

    if (known) {
      return { sha, files: known.files, automations: known.automations };
    }
    const tarball = await githubRaw(`/repos/${ repo }/tarball/${ sha }`, 'application/vnd.github+json', { owner }).catch(refused(`would not send ${ repo }@${ sha.slice(0, 12) }`));
    const tarFiles = untarFn(Buffer.from(await tarball.arrayBuffer()));
    const files = {};

    for (const [repoPath, content] of Object.entries(tarFiles)) {
      const key = seedKeyFor(repoPath, root);

      if (key) {
        files[key] = content;
      }
    }
    const automations = automationRepoParse(tarFiles, root);

    if (!Object.keys(files).some((k) => /^skills\/[^/]+\/SKILL\.md$/.test(k))) {
      throw failure(502, `${ repo }@${ sha.slice(0, 12) } has no skills under ${ root }/.claude/skills.`);
    }
    // The step that lays a workspace out is one of the repository's files now. A seed without
    // it cannot be laid out at all, so a commit that lost it is refused like one with no skills.
    if (!files['layout.mjs']) {
      throw failure(502, `${ repo }@${ sha.slice(0, 12) } has no ${ root }/seed/layout.mjs.`);
    }
    aiSkillsShas.set(sha, { files, automations });
    // A commit or two of each repository read: older ones are nobody's any more.
    for (const old of [...aiSkillsShas.keys()].slice(0, -4)) {
      aiSkillsShas.delete(old);
    }
    log(`[dev-api] skills from ${ repo }@${ sha.slice(0, 12) }: ${ Object.keys(files).length } files, ${ Object.keys(automations.defs).length } automations`);

    return {
      sha, files, automations, fresh: true,
    };
  }

  async function aiSkillsRead(owner) {
    const chosen = devSettingsSkills(devSettingsFn(), aiSkillsDefaultRepo);
    let read;

    try {
      aiSkillsRepoOrRefuse();
      try {
        read = { ...await aiSkillsCommit(chosen.repo, owner), source: chosen.source };
      } catch (e) {
        if (!aiSkillsUnreadable(e) || !aiSkillsDefaultRepo || aiSkillsDefaultRepo === chosen.repo) {
          throw e;
        }
        read = { ...await aiSkillsCommit(aiSkillsDefaultRepo, owner), source: 'built-in' };
      }
    } catch (e) {
      const held = aiSkillsHeld.get(owner);
      // Refused: only Workbench's own, read by them before. An outage: whatever they had, else the kept copy.
      const last = aiSkillsUnreadable(e) ? (held?.source === 'built-in' ? held : null) : held || aiSkillsSaved || await aiSkillsSnapshot();

      if (last) {
        logError(`[dev-api] keeping skills from ${ last.sha.slice(0, 12) }: ${ e.message || e }`);
        aiSkillsHeld.set(owner, {
          ...last, source: last.source || chosen.source, checkedAt: now(), failure: String(e.message || e),
        });

        return aiSkillsHeld.get(owner);
      }
      throw e.status ? e : failure(503, `The skills could not be fetched from ${ chosen.repo }: ${ e.message || e }`);
    }
    aiSkillsHeld.set(owner, {
      sha: read.sha, files: read.files, automations: read.automations, source: read.source, checkedAt: now(), failure: '',
    });
    if (read.fresh && read.source !== 'built-in') {
      aiSkillsSaved = { sha: read.sha, files: read.files, automations: read.automations };
      await saveAiSkillsSnapshot(aiSkillsSaved).catch((e) => logError('[dev-api] could not keep the ai-skills snapshot:', e.message || e));
    }

    return aiSkillsHeld.get(owner);
  }

  /**
   * The repository's files at the branch's current commit, as `person` reads them, else whoever acts now (P2.12,
   * coordinator decision 3): with their own GitHub token, checked at most once a minute each, and only downloaded when the
   * commit moved.
   */
  async function aiSkillsFiles(force = false, person = null) {
    const owner = String(person?.owner || await githubOwner().catch(() => '') || '');
    const held = aiSkillsHeld.get(owner);

    if (!force && held && now() - held.checkedAt < checkMs) {
      return held;
    }
    if (!aiSkillsInFlight.has(owner)) {
      aiSkillsInFlight.set(owner, aiSkillsRead(owner).finally(() => aiSkillsInFlight.delete(owner)));
    }

    return aiSkillsInFlight.get(owner);
  }

  /** What the extension itself ships, without anything the repository owns. */
  function shippedSeed() {
    const seed = bakedSeed();

    for (const key of Object.keys(seed)) {
      if (repoOwnsKey(key)) {
        delete seed[key];
      }
    }

    return seed;
  }

  /** The overrides: SKILL.md text by skill, other files by `<skill>/<file>`, and the ConfigMap's version. */
  async function skillOverrides() {
    try {
      const map = await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ skillsMap }`);
      const skills = {};
      const files = {};

      for (const [key, value] of Object.entries(map.data || {})) {
        const skill = /^skill__([a-z0-9-]+)$/.exec(key);
        const file = /^file__([a-z0-9-]+)__(.+)$/.exec(key);

        if (skill) {
          skills[skill[1]] = value;
        } else if (file && SKILL_FILE.test(file[2])) {
          files[`${ file[1] }/${ file[2] }`] = value;
        }
      }

      return { skills, files, version: map.metadata?.resourceVersion || '' };
    } catch (e) {
      if (e.status === 404) {
        return { skills: {}, files: {}, version: '' };
      }
      throw e;
    }
  }

  /**
   * The seed the workspaces are laid out from: what shipped, the repository's files, then the edited skills, the
   * cluster's and `person`'s own over them (person-defaults.mjs; nobody's, the cluster's alone).
   */
  async function agentSeed(person = null) {
    const seed = { ...shippedSeed(), ...(await aiSkillsFiles(false, person)).files };
    const { skills, files } = await skillOverridesFor(person);

    for (const [name, content] of Object.entries(skills)) {
      seed[`skills/${ name }/SKILL.md`] = content;
    }
    for (const [path, content] of Object.entries(files)) {
      seed[`skills/${ path }`] = content;
    }

    return seed;
  }

  /**
   * GET /agent-seed/skills (P2.7): the skills the agent pod lays out at each pane start (seed/shell.sh, after its
   * `/seed/skills__*` loop), as one object of `skills/...` paths under `~/.claude/` to their text. Only the agent pod
   * reads it.
   */
  async function agentSeedSkills(req) {
    const caller = await routeGuardCaller(req);

    if (caller?.class !== 'agent') {
      throw failure(403, 'Only the agent pod reads its person\'s skills.');
    }
    // The pod's own person: since phase 3 a person's own pod (P3.2) reads theirs, by the user id its namespace names.
    const seed = await agentSeed(await peopleAgent(String(caller.userId || '')));

    return Object.fromEntries(Object.entries(seed).filter(([at, text]) => at.startsWith('skills/') && typeof text === 'string'));
  }

  /** What the seed is now, for a workspace to compare its own copy against: shipped hash, repository commit, overrides (`person`'s own over the cluster's). */
  async function seedVersion(person = null) {
    if (!bakedVersion) {
      bakedVersion = fnv(JSON.stringify(shippedSeed()));
    }
    const { sha } = await aiSkillsFiles(false, person);
    const overrides = (await skillOverridesFor(person)).version;
    // A person's own part (`<cluster>.<userId>-<resourceVersion>`) as digits, all a ready stamp's seed takes (agent-reads.mjs).
    const version = /^\d*$/.test(overrides) ? overrides : String(parseInt(fnv(overrides), 16));

    return `${ bakedVersion }+${ sha.slice(0, 12) }${ version ? `+${ version }` : '' }`;
  }

  /** The skills as `person` has them (P2.11): their own edits over the cluster's; nobody's, the cluster's alone. */
  async function listSkills(person = null) {
    const seed = (await aiSkillsFiles(false, person)).files;
    const { skills, files } = await skillOverridesFor(person);
    const names = Object.keys(seed).map((key) => /^skills\/([a-z0-9-]+)\/SKILL\.md$/.exec(key)?.[1]).filter(Boolean);

    for (const name of Object.keys(skills)) {
      if (!names.includes(name)) {
        names.push(name);
      }
    }

    return names.sort().map((name) => ({
      name,
      description: skillDescription(skills[name] ?? seed[`skills/${ name }/SKILL.md`]),
      overridden:  name in skills || Object.keys(files).some((path) => path.startsWith(`${ name }/`)),
      // How many files the skill carries beside its prose, so the list can say so without
      // reading every skill.
      files:       skillFileNames(name, seed, files).length,
    }));
  }

  async function readSkill(name, person = null) {
    if (!SKILL_NAME.test(name)) {
      throw failure(400, 'Not a skill name.');
    }
    const seed = (await aiSkillsFiles(false, person)).files;
    const baked = seed[`skills/${ name }/SKILL.md`] || '';
    const { skills, files } = await skillOverridesFor(person);

    if (!baked && !(name in skills)) {
      throw failure(404, `There is no skill called ${ name }.`);
    }

    return {
      name,
      content:    skills[name] ?? baked,
      baked,
      overridden: name in skills,
      // The scripts and manifests the prose tells the agent to run, each with the same three
      // facts as the prose itself: what it is now, what shipped, and whether those differ.
      files:      skillFileNames(name, seed, files).map((path) => ({
        path,
        content:    files[`${ name }/${ path }`] ?? seed[`skills/${ name }/${ path }`] ?? '',
        baked:      seed[`skills/${ name }/${ path }`] || '',
        overridden: `${ name }/${ path }` in files,
      })),
    };
  }

  async function writeConfigValue(key, value) {
    if (value === null) {
      await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ skillsMap }`, { method: 'PATCH', body: JSON.stringify({ data: { [key]: null } }) });

      return;
    }
    await k8sUpsertConfigMapFn(k8s, {
      namespace,
      name:   skillsMap,
      data:   { [key]: value },
      labels: { 'dev.rancher.io/kind': 'skills' },
    });
  }

  async function writeSkillOverride(name, content, path = 'SKILL.md') {
    await k8sUpsertConfigMapFn(k8s, {
      namespace,
      name:   skillsMap,
      data:   { [overrideKey(name, path)]: content },
      labels: { 'dev.rancher.io/kind': 'skills' },
    });
  }

  /** The file committed to the skills repository, on the branch every workspace is laid out from. */
  async function commitSkill(name, content, message, path = 'SKILL.md') {
    const filePath = `${ root }/.claude/skills/${ name }/${ path }`;
    let sha = '';

    aiSkillsRepoOrRefuse();

    try {
      const current = await ghRest('GET', `/repos/${ aiSkillsRepo() }/contents/${ filePath }?ref=${ encodeURIComponent(ref) }`);

      sha = current.sha || '';
      if (Buffer.from(current.content || '', 'base64').toString('utf8') === content) {
        return { committed: false, url: current.html_url || '' };
      }
    } catch (e) {
      if (e.status !== 502 || !/-> 404/.test(e.message)) {
        throw e;
      }
    }
    const result = await ghRest('PUT', `/repos/${ aiSkillsRepo() }/contents/${ filePath }`, {
      message: message || `Skill ${ name }: ${ path === 'SKILL.md' ? 'updated' : `${ path } updated` } from Workbench`,
      content: Buffer.from(content, 'utf8').toString('base64'),
      branch:  ref,
      ...(sha ? { sha } : {}),
    });

    return { committed: true, url: result.commit?.html_url || result.content?.html_url || '' };
  }

  async function dropSkillOverride(name, path = 'SKILL.md') {
    try {
      await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ skillsMap }`, { method: 'PATCH', body: JSON.stringify({ data: { [overrideKey(name, path)]: null } }) });
    } catch (e) {
      if (e.status !== 404) {
        throw e;
      }
    }
  }

  /**
   * Save one file of a skill: the override for every workspace, and - when asked - the commit to
   * the repo. Saving the shipped text back drops the override rather than keeping a copy of it.
   */
  async function saveSkill(name, body) {
    if (!SKILL_NAME.test(name)) {
      throw failure(400, 'Not a skill name.');
    }
    const path = String(body?.path || 'SKILL.md');

    if (path !== 'SKILL.md' && !SKILL_FILE.test(path)) {
      throw failure(400, `${ path } is not a file of a skill.`);
    }
    const content = String(body?.content || '');

    if (!content.trim()) {
      throw failure(400, `${ path === 'SKILL.md' ? 'The skill' : path } is empty.`);
    }
    const key = `skills/${ name }/${ path }`;
    const baked = (await aiSkillsFiles()).files[key] || '';

    if (content === baked) {
      await dropSkillOverride(name, path);
    } else {
      await writeSkillOverride(name, content, path);
    }
    const commit = body?.commit ? await commitSkill(name, content, String(body?.message || ''), path) : null;

    // Committed, the repository has the text, so the override is a copy of it: pull the new commit
    // and let the override go, or the page keeps calling a committed skill "edited".
    if (commit) {
      const fresh = await aiSkillsFiles(true).catch(() => null);

      if (fresh?.files[key] === content) {
        await dropSkillOverride(name, path);
      }
    }

    const { skills, files } = await skillOverrides();

    return {
      ok:         true,
      overridden: path === 'SKILL.md' ? name in skills : `${ name }/${ path }` in files,
      commit,
      // The saver's: what their workspaces' rollout is watched for (skills.ts, seedRolledOut).
      version:    await seedVersion(defaultsPerson()),
    };
  }

  return {
    defaultRepo: () => aiSkillsDefaultRepo,
    aiSkillsDefaultRefresh,
    aiSkillsRepo,
    aiSkillsRepoOrRefuse,
    aiSkillsSnapshot,
    saveAiSkillsSnapshot,
    aiSkillsUnreadable,
    aiSkillsCommit,
    aiSkillsFiles,
    aiSkillsRead,
    shippedSeed,
    skillOverrides,
    agentSeedSkills,
    agentSeed,
    seedVersion,
    listSkills,
    readSkill,
    writeConfigValue,
    writeSkillOverride,
    commitSkill,
    saveSkill,
    dropSkillOverride,
  };
}
