// Keep a capture's preference writes out of the person's account (2026-11-27).
//
// A fresh Rancher load saves the whole `userpreferences` document (last-visited, theme, ...) as the person
// whose token the tab holds: from an agent's capture that moves where the person lands after login, and a
// theme committed for the capture could ride along. So every write to it is answered here, in the tab, with
// what was sent (the page goes on as if it saved), and reads go through. Each write is kept, so a check can
// say what the page tried to save.

/** Answer every non-GET to `userpreferences` locally; answers the list of writes held back. */
export async function holdPreferenceWrites(page) {
  const held = [];

  page.on('Fetch.requestPaused', (p) => {
    const { requestId, request } = p;

    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      page.send('Fetch.continueRequest', { requestId }).catch(() => {});

      return;
    }
    held.push({ method: request.method, url: request.url.replace(/^https?:\/\/[^/]+/, ''), body: request.postData || '' });
    page.send('Fetch.fulfillRequest', {
      requestId,
      responseCode:    200,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body:            Buffer.from(request.postData || '{}').toString('base64'),
    }).catch(() => {});
  });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*userpreferences*', requestStage: 'Request' }] });

  return held;
}
