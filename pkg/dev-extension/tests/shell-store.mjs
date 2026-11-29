// A stand-in for @rancher/shell 3.0.11's Vuex store, as much of it as the entry gate, the pill and the live feed read,
// shared by the live dev tests. Since Phase 3b it models the one property of the real store that decides whether a
// watcher ever runs again (agents/docs/live-dev/plan.md, "Phase 3b, as built"):
//
// - `state.managementReady` is reactive: a watcher that read it runs again when loadManagement commits it true
//   (store/index.js's managementChanged, after the schemas are in).
// - `auth/loggedIn` and `auth/fromHeader` are value getters over the auth module's reactive state: the same.
// - `management/schemaFor` is a getter whose value is a function. Before loadManagement it throws, as the shell's does
//   ("Schemas aren't loaded yet"): that throw is what took 0.3.806's offer away, the gate asking before the schemas
//   were in. After it, a watcher that calls it tracks nothing here, the worst the shell's schema cache could do, so
//   the only watcher that passes is one of a reactive value. The stand-in this replaces answered at once and re-ran
//   every watcher on any change, which is why the tests passed and the dashboard drew no offer.
//
// Watchers run synchronously on a change, and only those that read what changed. A watcher whose getter throws gets
// undefined, as Vue's watch does once it has reported the error.

/** isAdminUser's five schemas (shell 3.0.11's store/type-map.js). */
export const ADMIN_SCHEMAS = ['management.cattle.io.setting', 'management.cattle.io.feature', 'catalog.cattle.io.app', 'catalog.cattle.io.clusterrepo', 'catalog.cattle.io.operation'];

function schemasOf(admin) {
  return new Map(ADMIN_SCHEMAS.map((type) => [type, { id: type, resourceMethods: admin ? ['GET', 'PUT', 'DELETE'] : ['GET'] }]));
}

/**
 * `admin`: whether the person's schemas say admin once loaded. `ready`: whether loadManagement has run (by default
 * when `admin`, so `{ admin: true }` is an admin's page after boot and `{ admin: false }` is any page before it).
 */
export function shellStore({ admin = false, ready = admin, loggedIn = true } = {}) {
  const watchers = new Set();
  let reading = null;
  const note = (key) => {
    if (reading) {
      reading.add(key);
    }
  };
  const raw = { managementReady: !!ready };
  const state = new Proxy(raw, {
    get(target, key) {
      if (typeof key === 'string') {
        note(`state.${ key }`);
      }

      return target[key];
    },
  });
  const auth = { loggedIn };
  let schemas = ready ? schemasOf(admin) : null;
  const schemaFor = (type) => {
    if (!schemas) {
      throw new Error('Schemas aren\'t loaded yet');
    }

    return schemas.get(type);
  };
  const getters = {
    get 'auth/fromHeader'() {
      note('auth');

      return auth.loggedIn ? 'true' : 'false';
    },
    get 'auth/loggedIn'() {
      note('auth');

      return auth.loggedIn;
    },
    get 'management/schemaFor'() {
      return schemaFor;
    },
  };
  const evaluate = (w) => {
    reading = new Set();
    try {
      return w.fn(state, getters);
    } catch (e) {
      return undefined;
    } finally {
      w.deps = reading;
      reading = null;
    }
  };
  const changed = (key) => {
    for (const w of [...watchers]) {
      if (!watchers.has(w) || !w.deps.has(key)) {
        continue;
      }
      const now = evaluate(w);

      if (now !== w.last) {
        const was = w.last;

        w.last = now;
        w.cb(now, was);
      }
    }
  };
  const store = {
    state,
    getters,
    watch(fn, cb) {
      if (this !== store) {
        throw new TypeError('store.watch called off its store');
      }
      const w = { fn, cb };

      w.last = evaluate(w);
      watchers.add(w);

      return () => watchers.delete(w);
    },
  };

  return {
    store,
    /** How many watchers are still waiting. */
    watching: () => watchers.size,
    /** loadManagement: the schemas arrive (nothing hears that), then managementReady is committed (watchers of it run). */
    loadManagement(asAdmin = true) {
      schemas = schemasOf(asAdmin);
      raw.managementReady = true;
      changed('state.managementReady');
    },
    /** The schemas alone, as a watcher through schemaFor would need to hear them: nothing does. */
    schemasArrive(asAdmin = true) {
      schemas = schemasOf(asAdmin);
    },
    /** The name the earlier tests use: an admin's page whose management store has just loaded. */
    becomeAdmin() {
      this.loadManagement(true);
    },
    signIn() {
      auth.loggedIn = true;
      changed('auth');
    },
  };
}
