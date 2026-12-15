// One file onto GitHub's `user-attachments` through the React pull request page, which GitHub serves in
// place of the classic one and which has no classic uploader and no file input (2026-12-09, #19786).
//
// The way in is the page's bottom comment box: given a file the way a person pasting it would give one,
// it uploads it and writes the asset's URL into its own value. So dev-api (uploadToGithub) asks the page
// which uploader it has, pastes the file into that box, reads the URL back and puts the box back as it
// found it, while every request that could write to GitHub, other than the upload's own, is refused in
// the tab. The two in-page functions are serialized into the shared browser's tab, so they use nothing
// from this module; tests run them against a fake page. Inlined into dev-api's bundle: every top-level
// name is `githubUpload*` or `GITHUB_UPLOAD_*`.

/**
 * In the page, once a second while it loads: which uploader it offers. `classic` is the old comment
 * form's upload token; `react` is the bottom comment box once React has taken it over. That box is in
 * the server's HTML seconds before React replaces it with its own, and a paste into the first one is
 * lost, so `box` without `mode` means wait. The bottom box is the last one with this placeholder: the
 * description's hidden edit form is another Markdown box, and can already hold an attachment's URL.
 */
export const GITHUB_UPLOAD_PROBE = () => {
  const box = [...document.querySelectorAll('textarea[aria-label="Markdown value"][placeholder="Leave a comment"]')].pop();

  return {
    mode:      document.querySelector('input.js-data-upload-policy-url-csrf') ? 'classic' : box && Object.keys(box).some((k) => k.startsWith('__reactProps')) ? 'react' : '',
    box:       !!box,
    loaded:    location.hostname === 'github.com' && document.readyState === 'complete',
    signedOut: !document.querySelector('meta[name="user-login"]')?.content,
  };
};

/**
 * In the page: `name` (base64 `b64`, type `ct`) pasted into the bottom comment box, answered with the
 * `user-attachments` URL the box writes for it. Only a URL the box did not hold before counts. The box
 * is put back as it was whatever happens (empty, unless somebody had a draft in it), because GitHub
 * keeps a comment box's text and the shared browser is everybody's. Throws at once when the box says
 * the upload failed, and after ten seconds when it never took the file at all.
 */
export const GITHUB_UPLOAD_REACT = async({ b64, name, ct }) => {
  const box = [...document.querySelectorAll('textarea[aria-label="Markdown value"][placeholder="Leave a comment"]')].pop();
  const before = box.value;
  const files = new DataTransfer();

  files.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type: ct }));
  box.focus();
  box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }));
  try {
    for (let i = 1; i <= 180; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const href = (box.value.match(/https:\/\/github\.com\/user-attachments\/assets\/[\w-]+/g) || []).find((h) => !before.includes(h));

      if (href) {
        return href;
      }
      if (/Failed to upload/.test(box.value) || (i >= 20 && box.value === before)) {
        throw new Error(`the comment box did not upload it (${ box.value.trim().slice(0, 160) || 'it never took the file' })`);
      }
    }
    throw new Error('the comment box was still uploading it after 90 s');
  } finally {
    // React keeps its own copy of the text: the native setter and an input event are what a person's edit is.
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, before);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }
};

/**
 * Whether the upload's tab must not send `request` (CDP's `Fetch.requestPaused` request): anything that
 * writes to github.com or its API, except under `/upload/`, which is the upload itself (its policy and
 * its confirmation). The asset's own storage is another host, and reads go through, so the page loads
 * and uploads while a comment, a review or a draft it might try to save never leaves the tab.
 */
export function githubUploadHeld({ method, url }) {
  return /^(POST|PUT|PATCH|DELETE)$/.test(method) && /^https:\/\/(api\.)?github\.com\/(?!upload\/)/.test(url);
}

/**
 * Every request of the tab `session` (dev-api's cdpSession) paused and judged by githubUploadHeld from now
 * on: a held one is failed in the tab, the rest go on. Called on a blank tab, before it loads the page.
 */
export async function githubUploadGuard(session) {
  session.on('Fetch.requestPaused', ({ requestId, request }) => {
    session.send(...(githubUploadHeld(request) ? ['Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }] : ['Fetch.continueRequest', { requestId }])).catch(() => {});
  });
  await session.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
}
