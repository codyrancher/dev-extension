// scripts/server-bundle.mjs, leanSource: dev-api is sent without its indentation and without what nothing in it refers
// to. It has to be the same program all the same, which no test of the source sees, so the packed text is read here
// against the source and against the packing the other services get.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import eslintScope from 'eslint-scope';
import { inlineModules, leanSource, shippedSource } from '../../../scripts/server-bundle.mjs';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs');
const packed = Promise.all([inlineModules(SERVER), shippedSource(SERVER), shippedSource(SERVER, { lean: true })]);
const tree = (code) => parse(code, { ecmaVersion: 'latest', sourceType: 'module', ranges: true });
const all = (node, wanted, into = () => true) => [
  ...(wanted(node) ? [node] : []),
  ...(into(node) ? Object.values(node).flat().filter((n) => typeof n?.type === 'string').flatMap((n) => all(n, wanted, into)) : []),
];
const nameOf = (node) => node.id?.name || node.declarations?.map((d) => d.id.name || JSON.stringify(d.id.properties?.map((p) => p.key.name))).join() || '';

/** Every string, template and regular expression in a statement, as the program has it: only a tag (String.raw) sees how a template is spelled. */
function values(node) {
  const tagged = new Set(all(node, (n) => n.type === 'TaggedTemplateExpression').flatMap((n) => n.quasi.quasis));

  return all(node, (n) => n.type === 'TemplateElement' || n.regex || (n.type === 'Literal' && typeof n.value === 'string'))
    .map((n) => (n.regex ? `/${ n.regex.pattern }/${ n.regex.flags }` : n.type === 'Literal' ? n.value : n.value[tagged.has(n) ? 'raw' : 'cooked']));
}

/** The statements of `all` that `some` has left out; the rest have to be the same ones in the same order. */
function leftOut(before, after) {
  const out = [];
  const rest = [...after];

  for (const node of before) {
    if (rest.length && rest[0].type === node.type && nameOf(rest[0]) === nameOf(node)) {
      rest.shift();
    } else {
      out.push(node);
    }
  }
  assert.equal(rest.length, 0, 'nothing is there that was not, and nothing has moved');

  return out;
}

test('a small server: what nothing refers to goes, whatever may do something stays', () => {
  const lean = leanSource(`import fs from 'node:fs';
const used = [ 'a' ];
const SPARE = new Set([ 'b' ]);
const made = make();
const spread = [ ...used ];
const read = used.length;
function make() {
  if (used.length) {
    return { short, key: 1 };
  }
}
const short = \`
  kept \${used.map(x => {
    return x;
  })}
\`;
function spare() {
  return spareToo(SPARE);
}
function spareToo() {
  return spare();
}
function key() {}
function texted(a) {
  return a;
}
function asString() {
  return 1;
}
const held = (a) => {
  return a;
};
fs.writeFileSync('x', texted.toString() + String(asString) + held.toString());
`);

  assert.equal(lean, `import fs from 'node:fs';
const used = [ 'a' ];
const made = make();
const spread = [ ...used ];
const read = used.length;
function make() {
if (used.length) {
return { short, key: 1 };
}
}
const short = \`
  kept \${used.map(x => {
    return x;
  })}
\`;
function texted(a) {
  return a;
}
function asString() {
  return 1;
}
const held = (a) => {
  return a;
};
fs.writeFileSync('x', texted.toString() + String(asString) + held.toString());
`);
});

test('dev-api as sent has every string, template and regular expression of its source, character for character', async() => {
  const [source, , lean] = await packed;
  const before = tree(source).body.filter((n) => n.type !== 'EmptyStatement');
  const after = tree(lean).body;
  const gone = new Set(leftOut(before, after));
  let seen = 0;

  before.filter((n) => !gone.has(n)).forEach((node, i) => {
    const said = values(node);

    seen += said.length;
    assert.deepEqual(values(after[i]), said, nameOf(node) || `statement ${ i }`);
  });
  assert.ok(seen > 20_000, `${ seen } values compared`);
});

test('what dev-api goes without does nothing by being made, and nothing left in it needs it', async() => {
  const [, plain, lean] = await packed;
  const [before, after] = [tree(plain), tree(lean)];
  const gone = leftOut(before.body, after.body);

  assert.ok(gone.length > 100, `${ gone.length } left out`);
  for (const node of gone) {
    const runs = all(node, (n) => /Call|Member|Spread|Await|Assignment|Update|Tagged|Class|Pattern/.test(n.type) || (n.type === 'NewExpression' && !['Map', 'Set', 'WeakMap'].includes(n.callee.name)), (n) => !/Function/.test(n.type));

    assert.deepEqual(runs.map((n) => n.type), [], nameOf(node));
  }
  // A name that is no longer there would be looked for outside the program.
  const outside = (ast) => new Set(eslintScope.analyze(ast, { ecmaVersion: 2022, sourceType: 'module', fallback: 'iteration' }).globalScope.through.map((r) => r.identifier.name));
  const known = outside(before);

  assert.ok(known.has('process') && known.has('setTimeout'));
  assert.deepEqual([...outside(after)].filter((name) => !known.has(name)), []);
  // Nor is it asked for in another way: a module's own names are on no object, and nothing here runs a string as code.
  assert.deepEqual(all(after, (n) => ['eval', 'Function'].includes(n.name) || /^Export|^With/.test(n.type)).map((n) => n.name || n.type), []);
  assert.deepEqual([...new Set(all(after, (n) => n.object?.name === 'globalThis').map((n) => (n.computed ? 'by a string' : n.property.name)))].sort(), ['crypto', 'fetch']);
});

test('a function dev-api sends somewhere as text is the text it was', async() => {
  const [, plain, lean] = await packed;
  const [before, after] = [tree(plain), tree(lean)];
  const texts = (code, { body }) => new Map(body.flatMap((n) => n.declarations || n).filter((n) => /Function/.test((n.init || n).type)).map((n) => [n.id.name, code.slice(n.start, n.end)]));
  const [was, is] = [texts(plain, before), texts(lean, after)];
  const asText = new Set(all(before, (n) => n.type === 'CallExpression' && (n.callee.property?.name === 'toString' || n.callee.name === 'String'))
    .map((n) => (n.callee.name === 'String' ? n.arguments[0]?.name : n.callee.object.name)).filter((name) => was.has(name)));

  // Constants among them: `vpnUnb64` is one, over several lines.
  for (const known of ['vpnControllerMain', 'vpnUnb64', 'credentialHelperMain', 'claudeConnectionOfPending']) {
    assert.ok(asText.has(known), known);
  }
  for (const name of asText) {
    assert.equal(is.get(name), was.get(name), name);
  }
});

test('the VPN pod\'s template has the fingerprint it had, or every update would make that pod again', async() => {
  // As it is in dev-api, where an inlined module exports nothing.
  const plain = `${ (await shippedSource(path.join(path.dirname(SERVER), '..', 'vpn-pod.mjs'))).replace(/^export /gm, '') }\nexport const print = vpnHash(vpnControllerSource() + vpnStartScript());\n`;
  const [was, is] = await Promise.all([plain, leanSource(plain)].map((code) => import(`data:text/javascript;base64,${ Buffer.from(code).toString('base64') }`)));

  assert.match(was.print, /^[0-9a-f]{8}$/);
  assert.equal(is.print, was.print);
});
