// A page for the live dev tests to run the entry gate, the pill and the feed in (moved here from
// livedev-phase3.test.mjs in Phase 3b, which needs the same page). Each host function refuses a wrong `this` as
// Chrome does ("Illegal invocation"), and the window answers `window[id]` with the element of that id (Chrome's
// named access): the two ways page code has passed in node and failed in the browser.

/**
 * A stand-in for the page, as much of it as the gate, the pill and the feed touch. Each host function refuses a
 * wrong `this` as Chrome does ("Illegal invocation"), and the window answers `window[id]` with the element of that
 * id (Chrome's named access).
 */
export function page({ url = '/dashboard/home', storage = {} } = {}) {
  const log = {
    replaced: [], reloads: 0, navigations: [], opened: [], timers: [], cleared: [],
  };
  const illegal = (name) => new TypeError(`Failed to execute '${ name }': Illegal invocation`);
  const stored = new Map(Object.entries(storage));
  const sessionStorage = {
    getItem(key) {
      if (this !== sessionStorage) {
        throw illegal('getItem');
      }

      return stored.has(key) ? stored.get(key) : null;
    },
    setItem(key, value) {
      if (this !== sessionStorage) {
        throw illegal('setItem');
      }
      stored.set(key, String(value));
    },
    removeItem(key) {
      if (this !== sessionStorage) {
        throw illegal('removeItem');
      }
      stored.delete(key);
    },
  };
  const at = new URL(url, 'https://rancher.test');
  const location = {
    get pathname() {
      return at.pathname;
    },
    get search() {
      return at.search;
    },
    get hash() {
      return at.hash;
    },
    get href() {
      return at.href;
    },
    reload() {
      if (this !== location) {
        throw illegal('reload');
      }
      log.reloads++;
    },
    replace(to) {
      if (this !== location) {
        throw illegal('replace');
      }
      log.navigations.push(to);
    },
  };
  const history = {
    state: { position: 3 },
    replaceState(state, title, to) {
      if (this !== history) {
        throw illegal('replaceState');
      }
      log.replaced.push(to);
      history.state = state;
      const next = new URL(to, at.href);

      at.pathname = next.pathname;
      at.search = next.search;
      at.hash = next.hash;
    },
  };
  const elements = new Map();
  const listenersOf = () => ({});
  const element = (tag) => {
    const listeners = listenersOf();
    const el = {
      tagName:  tag.toUpperCase(),
      id:       '',
      style:    { cssText: '' },
      dataset:  {},
      children: [],
      attrs:    {},
      set textContent(text) {
        el.children = [];
        el._text = text;
      },
      get textContent() {
        return el._text ?? el.children.map((c) => c.textContent).join('');
      },
      setAttribute(name, value) {
        if (this !== el) {
          throw illegal('setAttribute');
        }
        el.attrs[name] = value;
      },
      appendChild(child) {
        if (this !== el) {
          throw illegal('appendChild');
        }
        el.children.push(child);
        child.parent = el;
        if (child.id) {
          elements.set(child.id, child);
        }

        return child;
      },
      remove() {
        if (this !== el) {
          throw illegal('remove');
        }
        if (el.parent) {
          el.parent.children = el.parent.children.filter((c) => c !== el);
        }
        if (elements.get(el.id) === el) {
          elements.delete(el.id);
        }
      },
      addEventListener(type, fn) {
        if (this !== el) {
          throw illegal('addEventListener');
        }
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener(type, fn) {
        if (this !== el) {
          throw illegal('removeEventListener');
        }
        listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
      },
      fire(type) {
        for (const fn of [...(listeners[type] || [])]) {
          fn({ type, target: el });
        }
      },
    };

    return el;
  };
  const body = element('body');
  const docListeners = {};
  const document = {
    body,
    documentElement: element('html'),
    visibilityState: 'visible',
    getElementById(id) {
      if (this !== document) {
        throw illegal('getElementById');
      }

      return elements.get(id) || null;
    },
    createElement(tag) {
      if (this !== document) {
        throw illegal('createElement');
      }

      return element(tag);
    },
    addEventListener(type, fn) {
      if (this !== document) {
        throw illegal('addEventListener');
      }
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      if (this !== document) {
        throw illegal('removeEventListener');
      }
      docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn);
    },
  };
  const winListeners = {};
  const own = {
    sessionStorage,
    location,
    history,
    addEventListener(type, fn) {
      if (this !== window) {
        throw illegal('addEventListener');
      }
      (winListeners[type] = winListeners[type] || []).push(fn);
    },
    dispatchEvent(event) {
      if (this !== window) {
        throw illegal('dispatchEvent');
      }
      for (const fn of [...(winListeners[event.type] || [])]) {
        fn(event);
      }

      return true;
    },
    open(to, target, features) {
      if (this !== window) {
        throw illegal('open');
      }
      log.opened.push({ to, target, features });

      return null;
    },
  };
  const window = new Proxy(own, {
    get: (target, key) => (key in target || typeof key !== 'string' ? target[key] : elements.get(key)),
  });
  const addScript = (id) => {
    const script = element('script');

    script.id = id;
    elements.set(id, script);

    return script;
  };
  const setVisible = (visible) => {
    document.visibilityState = visible ? 'visible' : 'hidden';
    for (const fn of [...(docListeners.visibilitychange || [])]) {
      fn({ type: 'visibilitychange' });
    }
  };
  const pill = () => {
    const el = elements.get('dev-channel-pill');

    return el ? { state: el.dataset.state, text: el.children[0]?.textContent, buttons: el.children.slice(1).map((b) => b.dataset.action), el } : null;
  };
  const press = (action) => pill().el.children.find((b) => b.dataset.action === action).fire('click');

  return {
    window, document, log, stored, at, addScript, setVisible, pill, press, elements, winListeners, docListeners,
  };
}

/** Chrome's timers, kept for the test to fire: a call with `this` bound to anything but the window is refused. */
export function chromeTimers(log) {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const pending = new Map();
  let next = 1;

  globalThis.setTimeout = function(fn, ms) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Failed to execute \'setTimeout\' on \'Window\': Illegal invocation');
    }
    const id = next++;

    pending.set(id, { fn, ms });
    log.timers.push({ id, ms });

    return id;
  };
  globalThis.clearTimeout = function(id) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Failed to execute \'clearTimeout\' on \'Window\': Illegal invocation');
    }
    log.cleared.push(id);
    pending.delete(id);
  };

  return {
    pending,
    elapse(ms = Infinity) {
      for (const [id, { fn, ms: when }] of [...pending]) {
        if (when <= ms) {
          pending.delete(id);
          fn();
        }
      }
    },
    restore() {
      globalThis.setTimeout = real.set;
      globalThis.clearTimeout = real.clear;
    },
  };
}
