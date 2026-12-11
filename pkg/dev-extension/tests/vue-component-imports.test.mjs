// Every component a .vue file registers or draws is one it imports or defines (multi-user phase 3, D's N=36).
//
// WorkspaceRail.vue listed AgentStateBody in `components` and drew it twice, with no import. The live build compiled
// it, tsc does not read a .vue's script, and the extension then failed as Rancher loaded it ("AgentStateBody is not
// defined"), so every Workbench page was a 404. Nothing else checks this, so this test does, for every .vue here:
//   - each entry of a `components: { ... }` block names something the file imports or defines;
//   - each PascalCase tag its template draws is registered there, imported (a `<script setup>`'s), or one of the
//     components Vue, vue-router or Rancher's shell register for every page;
//   - each name its script uses is imported, declared or a browser, Node or ES global (ESLint's no-undef, run here
//     because the repository's ESLint config does not load). The same checkpoint had also lost the rail's agentNow,
//     readAgent, finishRun and eight more, which fail only once the rail mounts.
import { createRequire } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(PKG, '..', '..');

/** Every .vue in the package, by its path from the package. */
function vueFiles(dir = '', out = []) {
  for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
    const rel = dir ? `${ dir }/${ entry.name }` : entry.name;

    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    if (entry.isDirectory()) {
      vueFiles(rel, out);
    } else if (entry.name.endsWith('.vue')) {
      out.push(rel);
    }
  }

  return out.sort();
}

/**
 * What every page has without importing it: Vue's built-ins, vue-router's two, and the shell's global formatters
 * (@shell/plugins/global-formatters.js registers each `components/formatter/<Name>.vue` by its file name).
 */
function globalComponents() {
  const names = new Set(['Transition', 'TransitionGroup', 'KeepAlive', 'Teleport', 'Suspense', 'Component', 'RouterLink', 'RouterView']);

  for (const shell of [path.join(ROOT, 'node_modules', '@rancher', 'shell'), path.join(ROOT, 'shell')]) {
    const dir = path.join(shell, 'components', 'formatter');

    if (fs.existsSync(dir)) {
      for (const file of fs.readdirSync(dir).filter((f) => /^[A-Z]\w+\.vue$/.test(f))) {
        names.add(file.replace(/\.vue$/, ''));
      }
    }
  }

  return names;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** A file's script (its comments out) and its template (everything outside script and style, comments out). */
function partsOf(text) {
  const script = [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const template = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '');

  return { script, template };
}

/** The names a script imports or declares. */
function knownNames(script) {
  const known = new Set();
  const add = (name) => {
    const n = name.trim().split(/\s+as\s+/).pop().trim();

    if (IDENT.test(n)) {
      known.add(n);
    }
  };

  // No quote or semicolon in the clause, so a side-effect import (`import './x.css';`) never runs on into the next.
  for (const m of script.matchAll(/\bimport\s+(?:type\s+)?([^;'"]*?)\s+from\s+['"][^'"]+['"]/g)) {
    const clause = m[1];
    const braces = /\{([\s\S]*)\}/.exec(clause);

    if (braces) {
      braces[1].split(',').forEach(add);
    }
    const outside = clause.replace(/\{[\s\S]*\}/, '');

    for (const part of outside.split(',')) {
      const star = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(part);

      add(star ? star[1] : part);
    }
  }
  for (const m of script.matchAll(/\b(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) {
    known.add(m[1]);
  }
  for (const m of script.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    m[1].split(',').forEach((part) => add(part.split(':').pop().split('=')[0]));
  }

  return known;
}

/** The text between a `{` at `open` and its own `}`. */
function braced(text, open) {
  let depth = 0;

  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') {
      depth++;
    } else if (text[i] === '}' && --depth === 0) {
      return text.slice(open + 1, i);
    }
  }

  return '';
}

/** Top-level comma-separated entries of an object literal's body. */
function entries(body) {
  const out = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];

    if ('{([' .includes(ch)) {
      depth++;
    } else if ('})]'.includes(ch)) {
      depth--;
    } else if (ch === ',' && depth === 0) {
      out.push(body.slice(start, i));
      start = i + 1;
    }
  }
  out.push(body.slice(start));

  return out.map((e) => e.trim()).filter(Boolean);
}

/** Each `components: { ... }` block's entries as `{ key, ref }`: the name it registers, and the identifier it takes. */
function registrations(script) {
  const out = [];

  for (const m of script.matchAll(/\bcomponents\s*:\s*\{/g)) {
    for (const entry of entries(braced(script, m.index + m[0].length - 1))) {
      const spread = /^\.\.\.\s*([A-Za-z_$][\w$]*)/.exec(entry);

      if (spread) {
        out.push({ key: '', ref: spread[1] });
        continue;
      }
      const pair = /^(['"]?)([\w$-]+)\1\s*:\s*([\s\S]+)$/.exec(entry);

      if (!pair) {
        out.push({ key: entry, ref: entry });
        continue;
      }
      // A value that is an identifier (or a member of one) or a call names that identifier; an arrow names none.
      const lead = /^([A-Za-z_$][\w$]*)\s*(?:\.|\(|$)/.exec(pair[3].trim());

      out.push({ key: pair[2], ref: /^\(?\s*[\w$,\s]*\)?\s*=>/.test(pair[3].trim()) || !lead ? '' : lead[1] });
    }
  }

  return out;
}

const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** What one .vue registers or draws that it neither imports nor defines: `<file>: <why>` lines. */
export function unresolvedComponents(file, text, globals = globalComponents()) {
  const { script, template } = partsOf(text);
  const known = knownNames(script);
  const registered = registrations(script);
  const keys = new Set(registered.flatMap((r) => (r.key ? [r.key, kebab(r.key)] : [])));
  // A component draws itself by its own `name` (a tree's rows, a skeleton's nested lines).
  const own = /^\s*name\s*:\s*['"]([\w-]+)['"]/m.exec(script)?.[1];

  if (own) {
    keys.add(own);
    keys.add(kebab(own));
  }
  const out = [];

  for (const { key, ref } of registered) {
    if (ref && !known.has(ref)) {
      out.push(`${ file }: components lists ${ key || `...${ ref }` } but nothing imports or defines ${ ref }`);
    }
  }
  const tags = new Set([...template.matchAll(/<([A-Z][\w]*)(?=[\s/>])/g)].map((m) => m[1]));

  for (const tag of [...tags].sort()) {
    if (!keys.has(tag) && !keys.has(kebab(tag)) && !known.has(tag) && !globals.has(tag)) {
      out.push(`${ file }: the template draws <${ tag }>, which is neither registered, imported nor global`);
    }
  }

  return out;
}

test('every component a .vue registers or draws is imported or defined there, or global (N=36)', () => {
  const files = vueFiles();
  const globals = globalComponents();

  assert.ok(files.length > 250, `found ${ files.length } .vue files`);
  assert.ok(globals.has('LiveDate'), 'the shell\'s global formatters were found');
  const problems = files.flatMap((file) => unresolvedComponents(file, fs.readFileSync(path.join(PKG, file), 'utf8'), globals));

  assert.deepEqual(problems, []);
  // Mutation: WorkspaceRail.vue without `import AgentStateBody from './agent/AgentStateBody.vue';` - fails, naming it.
});

/** Every name a .vue's script uses without importing or declaring it: `<file>:<line>: <message>` lines. */
export function undefinedNames(files) {
  const need = createRequire(path.join(ROOT, 'package.json'));
  const { Linter } = need('eslint');
  const linter = new Linter();

  linter.defineParser('vue-eslint-parser', need('vue-eslint-parser'));
  const config = {
    parser:        'vue-eslint-parser',
    parserOptions: {
      parser: need.resolve('@typescript-eslint/parser'), ecmaVersion: 2022, sourceType: 'module', lib: ['es2022', 'dom'],
    },
    env:   { browser: true, es2021: true, node: true },
    rules: { 'no-undef': 'error' },
  };

  return files.flatMap(({ file, text }) => linter.verify(text, config, { filename: file, allowInlineConfig: false })
    .map((m) => `${ file }:${ m.line }: ${ m.message }`));
}

test('every name a .vue\'s script uses is imported, declared or global (N=36)', () => {
  const files = vueFiles().map((file) => ({ file, text: fs.readFileSync(path.join(PKG, file), 'utf8') }));

  assert.deepEqual(undefinedNames(files), []);
  // Mutation: WorkspaceRail.vue without its agent-now import - fails, naming it and agentNow.
});

test('the check itself: a registration or a tag with nothing behind it is found; an import, a definition or a global is not', () => {
  const globals = new Set(['RouterLink']);
  const vue = (script, template) => `<script>\n${ script }\n</script>\n\n<template>\n${ template }\n</template>\n`;

  assert.deepEqual(unresolvedComponents('a.vue', vue("import Box from './Box.vue';\nexport default { components: { Box, Missing } };", '<Box><Missing /></Box>'), globals), [
    'a.vue: components lists Missing but nothing imports or defines Missing',
  ]);
  assert.deepEqual(unresolvedComponents('b.vue', vue("import { UiText as Text } from '../ui';\nconst Local = { name: 'Local' };\nexport default { components: { Text, Local, Later: () => import('./Later.vue'), 'old-name': Text } };", '<Text /><Local /><Later /><OldName /><RouterLink to="/" />'), globals), []);
  assert.deepEqual(unresolvedComponents('c.vue', vue('export default {};', '<Stray :a="1" />'), globals), [
    'c.vue: the template draws <Stray>, which is neither registered, imported nor global',
  ]);
  // A comment's word is not a component.
  assert.deepEqual(unresolvedComponents('d.vue', vue('// components: { Ghost }\nexport default {};', '<!-- <Ghost /> --><div />'), globals), []);
  // A side-effect import does not hide the import after it; a component draws itself by its own name.
  assert.deepEqual(unresolvedComponents('f.vue', vue("import './f.css';\nimport Row from './Row.vue';\nexport default {\n  name: 'TreeNode',\n  components: { Row },\n};", '<Row><TreeNode /></Row>'), globals), []);
  // The script check: a name used and never imported is found, in JS and in TS; a global or a DOM type is not.
  assert.deepEqual(undefinedNames([
    { file: 'g.vue', text: "<script>\nimport { a } from './a';\nexport default { data() { return { a, b, w: window.innerWidth }; } };\n</script>\n<template><div /></template>\n" },
    { file: 'h.vue', text: '<script lang="ts">\nconst s: ScrollBehavior = \'smooth\';\nexport default { mounted() { readAgent(s); } };\n</script>\n' },
  ]), ["g.vue:3: 'b' is not defined.", "h.vue:3: 'readAgent' is not defined."]);
  // A <script setup>'s imports are its components.
  assert.deepEqual(unresolvedComponents('e.vue', "<script setup>\nimport Card from './Card.vue';\n</script>\n<template><Card /></template>", globals), []);
});
