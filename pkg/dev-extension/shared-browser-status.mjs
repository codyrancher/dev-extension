// The shared browser's state in a person's words, from GET /system/health's `shared-browser` service (dev-api's
// shared-browser.mjs): the page's footer, the setup page's row and the inbox read it from here. Its pod being Running
// says nothing of its Chromium: on 2026-12-15 one ran for five hours without it and every page stayed green.
// Pure, for node tests.

/** The service's line in a health document, or null while there is none, or nothing is known of it yet. */
export function sharedBrowserOf(health) {
  const service = (health?.services || []).find((s) => s?.id === 'shared-browser');

  return service && ['ready', 'starting', 'down'].includes(service.state) ? service : null;
}

/** What the footer draws: `{ state, tone, text, title }`, or null for nothing. */
export function sharedBrowserSaid(health) {
  const service = sharedBrowserOf(health);

  if (!service) {
    return null;
  }
  if (service.state === 'ready') {
    return {
      state: 'ready', tone: 'done', text: 'Answering', title: 'The shared browser is answering',
    };
  }

  return {
    state: service.state, tone: service.state === 'down' ? 'error' : 'attention', text: 'Not answering', title: `The shared browser: Not answering · ${ service.reason }`,
  };
}

/**
 * The setup page's row for the shared browser, once its pod runs: what its Chromium says, in place of "Ready". Until
 * the pod runs the row is the install's own (a download, a failure), and it is left as it is, except for a browser that
 * was reported: its probes keep its pod from being Ready, and the row would wait for it without end.
 */
export function sharedBrowserRow(row, health) {
  const service = sharedBrowserOf(health);

  const waiting = row?.status === 'running' && !row.downloading && service?.state === 'down';

  if (!service || row?.id !== 'browser' || (row.status !== 'ready' && !waiting)) {
    return row;
  }
  if (service.state === 'ready') {
    return { ...row, said: 'Ready · answering' };
  }
  if (service.state === 'starting') {
    return {
      ...row, status: 'running', startedAt: 0, said: `Not answering · ${ service.reason }`,
    };
  }

  return {
    ...row,
    status:  'failed',
    said:    'Not answering',
    failure: {
      id: 'browser-silent', what: `Workbench ${ /^could not/.test(service.reason) ? service.reason : `found it not answering: ${ service.reason }` }.`, quote: '', fix: /without the debugging port/.test(service.reason) ? 'Close that Chromium on the shared browser\'s desktop, and Workbench starts its own within a minute.' : `Redeploy ${ row.resourceLabel } in Rancher. Its GitHub sign-in is kept.`,
    },
  };
}
