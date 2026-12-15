// A review's evidence goes up through the shared GitHub browser (server.mjs, uploadToGithub). When that
// browser has lost its GitHub session the pull request still loads - it is public - as the visitor's
// page, with no comment box and no sign-in form, and the upload used to wait a minute and then say the
// browser was signed in. GitHub names the person it serves in `meta[name="user-login"]`, empty for
// nobody: that says signed out at once, and where to sign in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');
const upload = server.slice(server.indexOf('async function uploadToGithub('), server.indexOf('function cleanAttachments('));
// What the page is asked once a second, since GitHub's React pull request page (2026-12-09): github-upload.mjs.
const probe = fs.readFileSync(path.join(PKG, 'dev-api/github-upload.mjs'), 'utf8');

test('signed out is told from the page GitHub serves, as soon as it is in, with where to sign in', () => {
  assert.match(upload, /page = await evaluate\(session, GITHUB_UPLOAD_PROBE\);/);
  assert.match(probe, /signedOut: !document\.querySelector\('meta\[name="user-login"\]'\)\?\.content,/);
  // Only on github.com and once it has loaded: the tab's about:blank has no such tag either.
  assert.match(probe, /loaded: {4}location\.hostname === 'github\.com' && document\.readyState === 'complete',/);
  assert.match(upload, /if \(page\.loaded && page\.signedOut\) \{\n\s+await githubSigninAsk\(githubSigninWho\(file\), `uploading \$\{ name \}`\)\.catch\(\(\) => \{\}\);\n\s+throw new Error\(`The shared GitHub browser is signed out of GitHub, so \$\{ name \} could not be uploaded and nothing was submitted\. Open it from the Tools page \(Open the GitHub browser\), sign in, and submit again\.`\);/);
  // An uploader is still what it waits for when signed in, the classic one first, and the button is on Tools, not Settings.
  assert.match(probe, /mode: {6}document\.querySelector\('input\.js-data-upload-policy-url-csrf'\) \? 'classic' : /);
  assert.doesNotMatch(upload, /open it from Settings/);
});
