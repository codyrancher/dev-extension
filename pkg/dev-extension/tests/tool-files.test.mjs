// A tool with a long script (V111, 2026-12-29): one had it in a value of its `env`, longer than Linux takes there, so it
// was saved, ended at every start with "argument list too long", and nobody was told. Such a value is refused as the
// tool is saved, `files` takes a text of any length, and a tool that can't start says why (refactor-step10's podTool).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import jsyaml from 'js-yaml';

import { hooksValidateHook, hooksValidateToolYaml } from '../dev-api/hooks-validate.mjs';
import { userToolApply, userToolDeployment } from '../dev-api/user-tools.mjs';
import { hooksGuideMarkdown } from '../dev-api/hooks-guide.mjs';

const tool = (...lines) => ['kind: tool', 'apiVersion: 1', 'name: notes', 'label: Notes', 'scope: personal', 'image: ghcr.io/example/notes:1', 'port: 8080', ...lines].join('\n');
const saved = (source) => hooksValidateHook({ id: 'notes', kind: 'tool', title: 'Notes', source });
const specOf = (source) => {
  const { errors, spec } = hooksValidateToolYaml(source);

  assert.deepEqual(errors, []);

  return spec;
};
/** The most one value may hold: 128 KiB, without the zero that ends it and, in `env`, the name and its `=`. */
const MOST = 131_071;
const MOST_ENV = MOST - 'SCRIPT='.length;

test('a value Linux starts nothing with is refused as the tool is saved, in one sentence with which it is, its size and the limit, and without its text', () => {
  const env = saved(tool('env:', '  SHORT: "1"', `  SCRIPT: "${ 'x'.repeat(195_348) }"`));

  assert.equal(env.ok, false);
  assert.deepEqual(env.errors, ['Field "env.SCRIPT" is too long: 195,348 bytes, and the most is 131,064. Put the text under "files" instead.']);
  assert.deepEqual(env.fields, { 'env.SCRIPT': env.errors[0] });
  for (const [key, list] of [['command', `[node, -e, "${ 'x'.repeat(MOST + 1) }"]`], ['args', `["-e", "a", "${ 'x'.repeat(MOST + 1) }"]`]]) {
    assert.deepEqual(saved(tool(`${ key }: ${ list }`)).errors, [`Item 3 of "${ key }" is too long: 131,072 bytes, and the most is 131,071. Put the text under "files" instead.`]);
  }
  // To the byte, and in bytes, not letters.
  assert.equal(saved(tool('env:', `  SCRIPT: "${ 'x'.repeat(MOST_ENV) }"`)).ok, true);
  assert.equal(saved(tool(`args: ["${ 'x'.repeat(MOST) }"]`)).ok, true);
  assert.equal(saved(tool('env:', `  SCRIPT: "${ 'x'.repeat(MOST_ENV + 1) }"`)).ok, false);
  assert.match(saved(tool('env:', `  SCRIPT: "${ 'é'.repeat(70_000) }"`)).errors[0], /is too long: 140,000 bytes/);
});

test('that is what Linux takes', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, () => {
  const starts = (args, env) => spawnSync('/bin/true', args, { env }).error?.code || '';

  assert.equal(starts(['x'.repeat(MOST)], { SCRIPT: 'x'.repeat(MOST_ENV) }), '');
  assert.equal(starts(['x'.repeat(MOST + 1)], {}), 'E2BIG');
  assert.equal(starts([], { SCRIPT: 'x'.repeat(MOST_ENV + 1) }), 'E2BIG');
});

test('files: a text under | or in quotes, read as YAML reads it, of any length a hook may have', () => {
  const lines = [
    'files:',
    '  main.mjs: |   # the server',
    '    #!/usr/bin/env node',
    '    const a = { b: "c" }; # not a comment of the definition',
    '',
    '      indented: more',
    '    end();',
    '',
    '',
    '  no-end.txt: |-',
    '      two',
    '      lines',
    '  quoted.json: "{\\"a\\": \\"b\\\\n\\"}"',
    '  empty.txt: |',
    'args: [/files/main.mjs]',
  ];
  const spec = specOf(tool(...lines));

  assert.deepEqual(spec.files, jsyaml.load(tool(...lines)).files);
  assert.equal(spec.files['main.mjs'], '#!/usr/bin/env node\nconst a = { b: "c" }; # not a comment of the definition\n\n  indented: more\nend();\n');
  assert.deepEqual(spec.args, ['/files/main.mjs'], 'what follows a text is read on');
  assert.deepEqual(specOf(tool()).files, {});
  const long = saved(tool('files:', '  main.mjs: |', ...Array(4000).fill(`    ${ 'x'.repeat(48) }`)));

  assert.equal(long.ok, true, long.errors[0]);
  assert.equal(long.toolSpec.files['main.mjs'].length, 196_000);
});

test('files: a name that is no file\'s, a text YAML refuses, and anything that is no text are refused', () => {
  const said = (...lines) => hooksValidateToolYaml(tool('files:', ...lines)).fields;

  for (const name of ['.', '..', '..data', `${ 'x'.repeat(254) }`]) {
    assert.match(said(`  ${ name }: "a"`)[`files.${ name }`] || '', /is not a file name/, name);
  }
  assert.deepEqual(said('  a.txt: |', '      two', '    one'), { 'files.a.txt': 'Line 11: the text of "files.a.txt" is indented less than its first line.' });
  assert.match(said('  a.txt:', '    secret: b').files, /nested objects under "files"/);
  assert.match(hooksValidateToolYaml(tool('files: a.txt')).fields.files, /must be a YAML mapping/);
});

const deployed = (...lines) => userToolDeployment({
  kind: 'u-notes', spec: specOf(tool(...lines)), owner: 'someone', ownerUid: 'u-test1', scope: 'personal',
});

test('a tool finds its files at /files, read-only, and a changed one makes a new pod', () => {
  const template = (text) => deployed('files:', `  main.mjs: "${ text }"`).spec.template;
  const { spec: { volumes, containers: [container] }, metadata } = template('one');

  assert.deepEqual(volumes, [{ name: 'files', configMap: { name: 'files' } }]);
  assert.deepEqual(container.volumeMounts, [{ name: 'files', mountPath: '/files', readOnly: true }]);
  assert.match(metadata.annotations['dev.rancher.io/tool-files'], /^[0-9a-f]{16}$/);
  assert.deepEqual(template('one'), template('one'));
  assert.notDeepEqual(template('two').metadata, metadata);
  const none = deployed().spec.template;

  assert.equal(none.spec.volumes, undefined);
  assert.equal(none.metadata.annotations, undefined);
  assert.equal(none.spec.containers[0].terminationMessagePolicy, 'FallbackToLogsOnError', 'what it said last is in its state, for the page');
});

test('the files are there before the pod, made as the person, and an Update replaces them all', async() => {
  const applied = async(there, ...lines) => {
    const calls = [];

    await userToolApply({
      k8s: async(path, { method = 'GET', headers = {}, body } = {}) => {
        calls.push({ call: `${ method } ${ path.split('/').slice(-2).join('/') }`, as: headers['Impersonate-User'], body: JSON.parse(body) });
        if (there && method === 'POST') {
          throw Object.assign(new Error('exists'), { status: 409 });
        }
      },
      caller: { userId: 'u-test1' }, kind: 'u-notes', spec: specOf(tool(...lines)), owner: 'someone', ownerUid: 'u-test1', scope: 'personal',
    });

    return calls;
  };
  const NS = 'dev-u-u-test1-u-notes';
  const first = await applied(false, 'files:', '  main.mjs: "one"');

  assert.deepEqual(first.map((c) => c.call), ['POST v1/namespaces', `POST ${ NS }/configmaps`, `POST ${ NS }/deployments`, `POST ${ NS }/services`]);
  assert.ok(first.every((c) => c.as === 'u-test1'));
  assert.deepEqual(first[1].body.data, { 'main.mjs': 'one' });
  assert.deepEqual([first[1].body.metadata.name, first[1].body.metadata.namespace], ['files', NS]);
  assert.deepEqual((await applied(true, 'files:', '  main.mjs: "one"')).map((c) => c.call), [
    'POST v1/namespaces', `PATCH namespaces/${ NS }`, `POST ${ NS }/configmaps`, 'PUT configmaps/files', `POST ${ NS }/deployments`, `PATCH deployments/${ NS }`, `POST ${ NS }/services`, `PATCH services/${ NS }`,
  ]);
  assert.ok(!(await applied(false)).some((c) => /configmaps/.test(c.call)), 'a tool without files has none');
});

test('the guide says how to give a tool a long script, with an example that is saved as it stands', () => {
  const guide = hooksGuideMarkdown();
  const [, example] = /A long script goes in `files`[\s\S]*?```yaml\n([\s\S]*?)```/.exec(guide);

  assert.match(specOf(tool(example)).files['main.mjs'], /^import http[^\n]*\nhttp\.createServer[^\n]*\n$/);
  assert.match(guide, /at `\/files\/<name>` in the container, read-only[^\n]*no program with more than 128 KiB in one value/);
});
