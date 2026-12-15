/**
 * The skill rollout: a seed that moved, laid out in every running workspace once.
 *
 * A skill saved - on the Skills page, by an agent through the API, or committed to the skills
 * repository - moves the seed's version, and a workspace takes the new files only when it is
 * prepared again. Every open tab used to watch the version and prepare every running workspace
 * itself, one after another, so three tabs meant three preparations of each and no open tab meant
 * none. dev-api's lease holder does it now. The version it last rolled out is kept in memory and in
 * a small file on the shared disk, so a restart - every publish is one - does not roll the same
 * version out again, and a process that is not the holder can still say where the rollout is.
 *
 * Pure apart from what `seedRollout` is handed, so tests/refactor-step4.test.mjs runs it on fakes.
 */

/**
 * What a seed version calls for, given the one last rolled out: `none`; `adopt`, when nothing has
 * been rolled out yet - the version is remembered and nothing is prepared, since every workspace
 * was prepared with the seed of its day when it last started; or `roll`.
 */
export function seedRolloutStep(rolled, version) {
  if (!version || version === rolled) {
    return 'none';
  }

  return rolled ? 'roll' : 'adopt';
}

/**
 * The rollout as one object. `check()` compares the seed's version with the last one rolled out
 * and, when it moved, prepares each running workspace in turn; a check asked for while one runs
 * runs again after it, so a save in the middle of a rollout is not missed. `answer()` is the state
 * `/agent-seed/rollout` serves and the file keeps.
 *
 * @param io.version  async () => the seed's version now.
 * @param io.running  () => the names of the workspaces to prepare, read when a rollout starts.
 * @param io.prepare  async (name) => one workspace prepared; a throw is that workspace's failure.
 * @param io.load     () => the record last saved, by this process or another, or null.
 * @param io.save     (record) => keep it.
 * @param io.publish  () => tell whoever is watching that it moved.
 * @param io.log      (line) => say what it did.
 * @param io.now      () => ms, for the tests.
 */
export function seedRollout(io) {
  const now = io.now || (() => Date.now());
  const log = io.log || (() => {});
  const state = {
    rolled: '', running: false, version: '', current: '', total: 0, done: [], failed: [], startedAt: '', endedAt: '',
  };
  let flight = null;
  let again = false;

  const answer = () => ({ ...state, done: [...state.done], failed: state.failed.map((f) => ({ ...f })) });
  const stamp = () => new Date(now()).toISOString();
  const moved = () => {
    io.save(answer());
    io.publish?.();
  };

  /**
   * The disk's record, when it is at least as new as what this process knows: another process may
   * have held the lease and rolled a version out since. Newer by `endedAt`, so a record this process
   * could not write does not send it round again. A rollout a restart cut short is not one that
   * finished: its `rolled` is still the version before, so it runs again from the start.
   */
  function take(record) {
    if (!record || String(record.endedAt || '') < state.endedAt) {
      return;
    }
    Object.assign(state, {
      rolled:    String(record.rolled || ''),
      version:   String(record.version || ''),
      total:     Number(record.total) || 0,
      done:      Array.isArray(record.done) ? record.done.map(String) : [],
      failed:    Array.isArray(record.failed) ? record.failed : [],
      startedAt: String(record.startedAt || ''),
      endedAt:   String(record.endedAt || ''),
      running:   false,
      current:   '',
    });
  }

  async function once() {
    take(io.load());
    const version = await io.version();
    const step = seedRolloutStep(state.rolled, version);

    if (step === 'adopt') {
      Object.assign(state, { rolled: version, endedAt: stamp() });
      io.save(answer());
      log(`${ version } taken as laid out: nothing was rolled out before it`);
    }
    if (step !== 'roll') {
      return step;
    }
    const names = [...new Set(io.running())];

    Object.assign(state, {
      running: true, version, current: '', total: names.length, done: [], failed: [], startedAt: stamp(), endedAt: '',
    });
    log(`${ state.rolled } -> ${ version }: preparing ${ names.length } running workspace(s), one at a time`);
    moved();
    for (const name of names) {
      state.current = name;
      moved();
      try {
        await io.prepare(name);
        state.done.push(name);
      } catch (e) {
        state.failed.push({ name, error: String(e?.message || e).slice(0, 300) });
      }
    }
    Object.assign(state, {
      rolled: version, running: false, current: '', endedAt: stamp(),
    });
    moved();
    log(`${ version } laid out in ${ state.done.length } workspace(s)${ state.failed.map((f) => `; ${ f.name } failed: ${ f.error }`).join('') }`);

    return step;
  }

  function check() {
    if (flight) {
      again = true;

      return flight;
    }
    flight = (async() => {
      try {
        let step = await once();

        while (again) {
          again = false;
          step = await once();
        }

        return step;
      } finally {
        flight = null;
        again = false;
      }
    })();

    return flight;
  }

  return { check, answer };
}

/**
 * One rollout per workspace owner (multi-user P2.11): a person's own skills move only their own workspaces' seed,
 * so each owner's version is rolled out to their workspaces alone. `io` is seedRollout's with the owner handed to
 * `version`, `running`, `load` and `save`, and `owners()`, whose workspaces are running, read as each check starts;
 * '' is nobody's, and the rollout of anyone with none of their own.
 */
export function seedRollouts(io) {
  const each = new Map();
  const of = (owner) => {
    if (!each.has(owner)) {
      each.set(owner, seedRollout({
        ...io,
        version: () => io.version(owner),
        running: () => io.running(owner),
        load:    () => io.load(owner),
        save:    (record) => io.save(owner, record),
      }));
    }

    return each.get(owner);
  };

  return {
    async check() {
      return Promise.all([...new Set(['', ...await io.owners()])].map((owner) => of(owner).check()));
    },
    answer: (owner = '') => of(owner).answer(),
  };
}
