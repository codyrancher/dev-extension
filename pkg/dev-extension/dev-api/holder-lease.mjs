// Which dev-api process is the one writer: a coordination.k8s.io Lease (step 12 of the data-model
// refactor, CO-13).
//
// dev-api runs one replica, but a release rolls it with a surge (maxSurge 1, maxUnavailable 0), so for
// the seconds of every roll two processes serve. What must happen once - the automations' recording,
// the status tick, setups, renders, idle stops, the conversation listing, the seed rollout - ran on
// whichever process held `lease.json` on the workspaces disk: a file written and then read back, which
// two processes writing at once could each read as theirs for a tick. This is a Lease instead,
// `dev-system/dev-api-holder`, taken and renewed through the apiserver's optimistic concurrency: every
// write carries the resourceVersion it read, so of two processes acting on one read exactly one write
// lands and the other is told 409.
//
//   - Renewed every 15 s, valid 45 s. Whether a holder has gone is judged by when this process last saw
//     the Lease change, by its own clock (client-go's rule), never by comparing the holder's renewTime
//     with another clock.
//   - `holderIdentity` is `<pod>@<pod IP>`, so a process that does not hold it can pass a write to the
//     one that does (write-forward.mjs).
//   - A holder that loses it - a 409 on its renewal, another name in it, a renewal that fails - stops
//     at once: `onLose` runs before this returns, and the holder-only loops look at what it set.
//   - On a stop the holder lets it go (an empty holderIdentity), so the next process takes it at its
//     next look rather than 45 s later.
//
// TRANSITIONAL (step 12, one release): `lease.json`. 0.3.795 knows only the file, so while one of its
// processes holds a fresh one (younger than 45 s, its own rule) a process here takes nothing, and names
// that process as the holder; and a process here that holds the Lease writes the file too, with its
// name, so a 0.3.795 process started beside it (a rollback) takes nothing either. The release after this
// one drops both.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `holderLease`
// or `HOLDER_LEASE_`. The apiserver client (`call`), the clock and the file are handed in.

/** The Lease, in dev-api's namespace. api.ts names it in dev-api's Role. */
export const HOLDER_LEASE_NAME = 'dev-api-holder';
/** How long a holder is believed after the Lease last moved, in the Lease's own unit. */
export const HOLDER_LEASE_SECONDS = 45;
/** How often the holder renews: three chances inside the 45 s. */
export const HOLDER_LEASE_RENEW_MS = 15_000;
/** How often a process that does not hold it looks: a released Lease is taken within this. */
export const HOLDER_LEASE_TRY_MS = 5_000;
/** The longest one call to the apiserver may take; a renewal that takes longer has failed. */
export const HOLDER_LEASE_CALL_MS = 5_000;
/** How old a look may be when a write asks who holds it, before the Lease is read again. */
export const HOLDER_LEASE_FRESH_MS = 2_000;

/** `holderIdentity` for a process: its pod's name, and the address it is reached at. */
export function holderLeaseIdentity(pod, ip) {
  return ip ? `${ pod }@${ ip }` : String(pod || '');
}

/** The pod and address a `holderIdentity` names; an identity without an `@` has no address. */
export function holderLeaseParse(identity) {
  const text = String(identity || '');
  const at = text.lastIndexOf('@');

  return at > 0 ? { pod: text.slice(0, at), ip: text.slice(at + 1) } : { pod: text, ip: '' };
}

/** This pod's address, from `os.networkInterfaces()`: eth0's IPv4 first, else any IPv4 that is not loopback. */
export function holderLeaseOwnIp(interfaces) {
  const named = Object.entries(interfaces || {}).sort(([a], [b]) => Number(b === 'eth0') - Number(a === 'eth0'));

  for (const [, addresses] of named) {
    for (const a of addresses || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal && a.address) {
        return a.address;
      }
    }
  }

  return '';
}

/** A Lease's time: MicroTime, RFC 3339 with six digits of fraction, which is what the apiserver takes. */
export function holderLeaseTime(ms) {
  return new Date(ms).toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');
}

/**
 * The keeper. `call(method, path, body)` answers the apiserver's parsed JSON or throws an Error whose
 * `status` is the HTTP status; `legacy` is `{ read, write, remove }` over `lease.json` (null to leave the
 * file alone); `resolve(pod)` answers a pod's address, for a 0.3.795 holder the file names without one.
 * `onTake()` and `onLose(why)` are this process starting and stopping its holder-only work.
 *
 * `attempt()` is one look (and a take or renewal when it may), one at a time however many ask;
 * `nextMs()` when the clock should look again; `target({ fresh })` who to send a write to: `{ self }`,
 * `{ pod, ip, legacy }`, or null when nobody may be sent it; `release()` lets go for a stop;
 * `holderPod()` and `report()` say what it knows.
 */
export function holderLeaseKeeper({
  call, namespace, pod, ip = '', name = HOLDER_LEASE_NAME, now = () => Date.now(), legacy = null, resolve = null,
  onTake = () => {}, onLose = () => {}, log = () => {},
}) {
  const me = holderLeaseIdentity(pod, ip);
  const all = `/apis/coordination.k8s.io/v1/namespaces/${ namespace }/leases`;
  const one = `${ all }/${ name }`;
  const state = {
    mine: false, stopping: false, holder: null, object: null, version: '', observedAt: 0, readAt: 0, lease: null,
  };
  const counts = {
    took: 0, lost: 0, acquired: 0, renewed: 0, takeovers: 0, renewFailures: 0, conflicts: 0, errors: 0, released: 0, olderHolder: 0,
  };
  let lastError = '';
  let lastLoss = null;
  let looking = null;

  const iso = (ms) => (ms ? new Date(ms).toISOString() : '');

  function take() {
    if (state.mine || state.stopping) {
      return;
    }
    state.mine = true;
    counts.took += 1;
    log(`holding ${ namespace }/${ name } as ${ me }`);
    onTake();
  }

  /** Stop being the holder, before anything else happens: the loops read what onLose sets. */
  function lose(why) {
    if (!state.mine) {
      return;
    }
    state.mine = false;
    // Who holds it now is not known until the next read, which the next write asks for at once.
    if (state.holder?.pod === pod) {
      state.holder = null;
    }
    state.readAt = 0;
    counts.lost += 1;
    lastLoss = { why, at: iso(now()) };
    log(`no longer holding ${ namespace }/${ name }: ${ why }`);
    onLose(why);
  }

  function failed(what, e) {
    lastError = `${ what }: ${ String(e?.message || e).slice(0, 200) }`;
  }

  function noted(object, t) {
    const spec = object?.spec || {};
    const version = String(object?.metadata?.resourceVersion || '');

    state.object = object || null;
    state.readAt = t;
    if (version !== state.version) {
      state.version = version;
      state.observedAt = t;
    }
    state.lease = object ? {
      holderIdentity: String(spec.holderIdentity || ''), renewTime: spec.renewTime || '', leaseTransitions: Number(spec.leaseTransitions) || 0, resourceVersion: version,
    } : null;
  }

  /** `lease.json` naming another process, fresh by 0.3.795's own rule; else null. */
  function olderHolder(t) {
    let held = null;

    try {
      held = legacy ? legacy.read() : null;
    } catch {
      held = null;
    }

    return held?.holder && held.holder !== pod && t - (Date.parse(held.at) || 0) < HOLDER_LEASE_SECONDS * 1000 ? held : null;
  }

  function mirror(t) {
    try {
      legacy?.write({ holder: pod, ip, at: new Date(t).toISOString() });
    } catch { /* a 0.3.795 process beside this one is the only reader; the Lease is the truth */ }
  }

  function unmirror() {
    try {
      if (legacy?.read()?.holder === pod) {
        legacy.remove();
      }
    } catch { /* gone already */ }
  }

  /** Let the Lease go when it names this process: an empty holder, which the next look anywhere takes. */
  async function letGo(object) {
    for (let tries = 0; tries < 2 && object; tries++) {
      if (String(object.spec?.holderIdentity || '') !== me) {
        return false;
      }
      try {
        noted(await call('PUT', one, {
          ...object, spec: { ...object.spec, holderIdentity: '', leaseDurationSeconds: 1, renewTime: holderLeaseTime(now()) },
        }), now());
        counts.released += 1;

        return true;
      } catch (e) {
        if (e?.status !== 409) {
          failed('letting the Lease go', e);

          return false;
        }
        object = await call('GET', one).catch(() => null);
      }
    }

    return false;
  }

  async function look() {
    const t = now();
    const older = olderHolder(t);
    let got = null;

    // The holder renews over what it last wrote: one call, and a 409 if anyone else wrote since.
    if (!(state.mine && state.object && !older)) {
      try {
        got = await call('GET', one);
      } catch (e) {
        if (e?.status !== 404) {
          counts[state.mine ? 'renewFailures' : 'errors'] += 1;
          failed('reading the Lease', e);
          state.holder = null;
          lose('the Lease could not be read');

          return;
        }
      }
      noted(got, t);
    } else {
      got = state.object;
    }
    const spec = got?.spec || {};
    const identity = String(spec.holderIdentity || '');
    const ours = identity === me;
    const live = !!identity && !ours && t - state.observedAt < (Number(spec.leaseDurationSeconds) || HOLDER_LEASE_SECONDS) * 1000;

    if (live) {
      state.holder = { ...holderLeaseParse(identity), legacy: false };
      lose(`the Lease names ${ identity }`);

      return;
    }
    if (older) {
      // A process from before the Lease (0.3.795) holds the file: it is the holder, and this one steps
      // back, letting go of a Lease it may hold so no other process here takes its word over the file's.
      counts.olderHolder += 1;
      state.holder = { pod: String(older.holder), ip: String(older.ip || ''), legacy: !older.ip };
      lose(`lease.json names ${ older.holder }`);
      if (ours) {
        await letGo(got);
      }

      return;
    }
    if (state.stopping) {
      state.holder = null;

      return;
    }
    const stamp = holderLeaseTime(t);
    const next = {
      ...spec, holderIdentity: me, leaseDurationSeconds: HOLDER_LEASE_SECONDS, renewTime: stamp,
    };

    if (!ours) {
      next.acquireTime = stamp;
      next.leaseTransitions = got ? (Number(spec.leaseTransitions) || 0) + 1 : 0;
    }
    try {
      const wrote = got
        ? await call('PUT', one, { ...got, spec: next })
        : await call('POST', all, {
          apiVersion: 'coordination.k8s.io/v1', kind: 'Lease', metadata: { name, namespace }, spec: next,
        });

      noted(wrote, t);
      if (state.stopping) {
        // A stop came while this write was in flight: release() lets go of what it wrote.
        return;
      }
      state.holder = { pod, ip, legacy: false };
      counts[ours && state.mine ? 'renewed' : 'acquired'] += 1;
      if (identity && !ours) {
        counts.takeovers += 1;
      }
      lastError = '';
      take();
      mirror(t);
    } catch (e) {
      state.holder = null;
      if (e?.status === 409) {
        counts.conflicts += 1;
        failed('another process wrote the Lease first', e);
        state.readAt = 0;
        state.object = null;
        lose('another process wrote the Lease first');

        return;
      }
      counts[state.mine ? 'renewFailures' : 'errors'] += 1;
      failed(ours ? 'renewing the Lease' : 'taking the Lease', e);
      state.object = null;
      lose('the Lease could not be renewed');
    }
  }

  function attempt() {
    if (!looking) {
      looking = look().finally(() => {
        looking = null;
      });
    }

    return looking;
  }

  /** Who a write goes to: this process, another (with its address), or null when no process may take it now. */
  async function target({ fresh = false } = {}) {
    if (state.mine && !state.stopping) {
      return { self: true, pod, ip };
    }
    if (fresh || now() - state.readAt >= HOLDER_LEASE_FRESH_MS) {
      await attempt();
    }
    if (state.mine && !state.stopping) {
      return { self: true, pod, ip };
    }
    const holder = state.holder;

    if (!holder || holder.pod === pod) {
      return null;
    }
    if (!holder.ip && resolve) {
      holder.ip = String(await Promise.resolve(resolve(holder.pod)).catch(() => '') || '');
    }

    return { ...holder };
  }

  /** For a stop: holder-only work ends now, the file is taken back, and the Lease is let go. */
  async function release() {
    state.stopping = true;
    lose('this process is stopping');
    unmirror();
    if (looking) {
      await looking.catch(() => {});
    }
    const released = await letGo(state.object && String(state.object.spec?.holderIdentity || '') === me ? state.object : await call('GET', one).catch(() => null));

    // Let go or not, the next write that lands here reads the Lease for whoever has it now.
    state.holder = null;
    state.readAt = 0;

    return released;
  }

  function holderPod() {
    return state.mine ? pod : state.holder?.pod || '';
  }

  function report() {
    return {
      lease:       `${ namespace }/${ name }`,
      identity:    me,
      holds:       state.mine,
      stopping:    state.stopping,
      holder:      state.holder ? { ...state.holder } : null,
      object:      state.lease,
      observedAt:  iso(state.observedAt),
      readAt:      iso(state.readAt),
      seconds:     HOLDER_LEASE_SECONDS,
      renewMs:     HOLDER_LEASE_RENEW_MS,
      tryMs:       HOLDER_LEASE_TRY_MS,
      transitions: counts.took + counts.lost,
      ...counts,
      lastError,
      lastLoss,
    };
  }

  return {
    attempt, target, release, holderPod, report, holds: () => state.mine, nextMs: () => (state.mine ? HOLDER_LEASE_RENEW_MS : HOLDER_LEASE_TRY_MS),
  };
}
