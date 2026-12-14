// Multi-user phase 2, step P2.4: where each call to external-services-api gets its person (I4). Every direct use of
// the client in server.mjs is listed here with its source, so a new one has to say whose it is: githubOwner's
// precedence (asked, the request's caller, the loop's person), the request's caller, or the service's own (no person).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');

/** Every direct call of the client, by the text from `extServices.` to the end of its options' first line. */
const direct = [...server.matchAll(/extServices\.(call|raw|follow)\(([^\n]*)/g)].map((m) => `${ m[1] }(${ m[2] }`);

const SOURCES = [
  // githubOwner: asked, else the request's caller, else the loop's person; '' is refused by the client.
  [/^call\(path, \{$/, 'githubCall and atlassianCall, both by githubOwner (asked, request, loop)'],
  [/^raw\(`\/github\/raw\?path=.*owner: await githubOwner\(owner\)/, 'githubRaw, by githubOwner'],
  [/^raw\(`\/jira\/attachments\/.*owner: await personOwnerOf\(req\)/, '/jira-attachment, the request\'s caller'],
  [/^call\('\/connections\/check', \{$/, '/connections/check, by githubOwner (the request\'s caller)'],
  [/^follow\('\/github\/stream'/, 'the change stream: a person\'s store\'s by its owner since P2.5, else the service\'s own'],
  [/^call\('\/system\/credentials', \{ service: true/, 'the service\'s own counts'],
  [/^call\('\/', \{ service: true/, 'the service\'s own version probe on boot'],
];

test('every direct call of the client says whose it is', () => {
  assert.ok(direct.length >= 7, `found ${ direct.length }`);
  for (const call of direct) {
    assert.ok(SOURCES.some(([re]) => re.test(call)), `a call with no person source listed: ${ call }`);
  }
  // The two shared paths, and the one call with options on lines of their own.
  assert.match(server, /owner: await githubOwner\(owner\), \.\.\.\(timeoutMs \? \{ timeoutMs \} : \{\}\),\n\s+\}\);\n\}/, 'atlassianCall');
  assert.match(server, /\.\.\.\(service \? \{ service \} : \{ owner: await githubOwner\(owner\) \}\)/, 'githubCall');
  assert.match(server, /value: String\(body\?\.value \|\| ''\), base: String\(body\?\.base \|\| ''\), username: String\(body\?\.username \|\| ''\) \}, owner: await githubOwner\(\), timeoutMs: 20_000,/, '/connections/check');
  assert.match(read('dev-api/external-services.mjs'), /accept: 'text\/event-stream', signal: stop\.signal, \.\.\.\(owner \? \{ owner, what: 'person' \} : \{ service: true \}\),/, 'the stream');
  assert.match(server, /\} : githubFrame, \{ signal, owner \}\);/, 'each stream by its owner');
});

function read(file) {
  return fs.readFileSync(path.join(here, '..', file), 'utf8');
}
