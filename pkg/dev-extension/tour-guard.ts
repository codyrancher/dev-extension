/**
 * While a guided tour plays, the page sends no write (tour-play.ts). A tour is data an agent wrote, and the data can
 * name any button: this is what makes "a tour shows and never changes anything" true of every tour, not only of one
 * whose check passed. The same rule the tours' checks have always held the page to, now held by the page itself:
 *
 *   - passed: Rancher's who-am-I (a POST that reads) and Rancher's own preference saves, which it makes on its own as
 *     a person moves between pages and which a tour cannot avoid, and likewise a workspace page's own visit writes
 *     (tour-writes.mjs says which);
 *   - answered as saved, never sent: the Workbench's preferences (a tab, a view, a filter a tour shows), so the page
 *     draws what it would and the person's own are as they were on the next load;
 *   - refused: every other write. The tour's card says one was stopped (`onBlocked`).
 *
 * Reads go through untouched. Installed on the first tour and never taken out: wrappers others put on `fetch` after
 * this one stay theirs, and with no tour playing this hands every call straight on.
 */

import { tourWriteRule } from './tour-writes.mjs';

let active = false;
let installed = false;
let blocked: (what: string) => void = () => {};

/** A request's path, without the host, for the card to name. */
function pathOf(url: string): string {
  try {
    return new URL(url, window.location.href).pathname;
  } catch (e) {
    return String(url).split('?')[0];
  }
}

function install(): void {
  if (installed) {
    return;
  }
  installed = true;

  const fetchBefore = window.fetch;

  window.fetch = function(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (!active) {
      return fetchBefore.call(this, input, init);
    }
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method || (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    const rule = tourWriteRule(method, url);

    if (rule === 'read' || rule === 'pass') {
      return fetchBefore.call(this, input, init);
    }
    if (rule === 'echo') {
      const body = typeof init?.body === 'string' ? init.body : '{}';

      return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    blocked(`${ String(method).toUpperCase() } ${ pathOf(url) }`);

    return Promise.resolve(new Response(JSON.stringify({ message: 'A guided tour is playing: nothing is saved while it does.' }), {
      status: 403, headers: { 'Content-Type': 'application/json' },
    }));
  };

  const proto = XMLHttpRequest.prototype;
  const openBefore = proto.open;
  const sendBefore = proto.send;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  proto.open = function(this: any, method: string, url: string | URL, ...rest: any[]) {
    this.__tourWrite = { method, url: String(url) };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (openBefore as any).call(this, method, url, ...rest);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  proto.send = function(this: any, body?: Document | XMLHttpRequestBodyInit | null) {
    const asked = this.__tourWrite || { method: 'GET', url: '' };
    const rule = active ? tourWriteRule(asked.method, asked.url) : 'read';

    if (rule === 'read' || rule === 'pass' || rule === 'echo') {
      // Rancher's own calls come this way; the Workbench's preferences go by fetch, so an echo here is passed too
      return sendBefore.call(this, body);
    }
    blocked(`${ String(asked.method).toUpperCase() } ${ pathOf(asked.url) }`);
    // As a request that never got out: the caller's error path, with nothing sent
    setTimeout(() => {
      this.dispatchEvent(new ProgressEvent('error'));
      this.dispatchEvent(new ProgressEvent('loadend'));
    }, 0);
  };
}

/** Turn the guard on for a tour; `onBlocked` hears each write it stops. Returns the switch that turns it off. */
export function guardTourWrites(onBlocked: (what: string) => void): () => void {
  install();
  active = true;
  blocked = onBlocked;

  return () => {
    active = false;
    blocked = () => {};
  };
}
