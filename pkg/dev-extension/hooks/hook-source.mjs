/**
 * A hook's source, read one way wherever it is read: its blocks, and its ES module syntax rewritten for `new Function`.
 * The tab runs what this answers, so a save checked with it (dev-api/hooks-validate.mjs) refuses only what would not run.
 * Pure, and safe in Node: nothing here runs a hook. Every top-level name starts with `hookSource`, since the generator
 * may put this in dev-api's one file.
 */

/** A `<template>` tag; a comment, a script or a style is matched whole, so a tag inside one is not counted. */
const HOOK_SOURCE_TEMPLATE_TAG = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<(\/?)template\b(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/gi;
/** `import <clause> from '<spec>'`: a default, a namespace or named bindings, or a default and either. */
const HOOK_SOURCE_IMPORT = /^[ \t]*import\s+([\w$]+(?:\s*,\s*(?:\*\s*as\s+[\w$]+|\{[^}]*\}))?|\*\s*as\s+[\w$]+|\{[^}]*\})\s*from\s*['"]([^'"\n]+)['"][ \t]*;?/gm;
const HOOK_SOURCE_NAME = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/;

/** `a, b as c` as [['a', 'a'], ['b', 'c']]. */
const hookSourceNames = (list) => list.split(',')
  .map((part) => HOOK_SOURCE_NAME.exec(part.trim()))
  .filter(Boolean)
  .map((m) => [m[1], m[2] || m[1]]);

/**
 * An SFC's top-level blocks. The template is the first `<template>` up to its own closing tag, so a slot or a `v-if`
 * inside it does not end it; null when there is none, or when it never closes, which `unclosed` tells apart.
 *
 * @returns {{ template: string|null, unclosed: boolean, scripts: { attrs: string, body: string }[], styles: { attrs: string, body: string }[] }}
 */
export function hookSourceBlocks(source) {
  const text = String(source ?? '');
  let template = null;
  let depth = 0;
  let from = 0;

  for (const tag of text.matchAll(HOOK_SOURCE_TEMPLATE_TAG)) {
    if (tag[2] === undefined || tag[3]) {
      continue;
    }
    depth += tag[2] ? -1 : 1;
    if (depth === 1 && !tag[2]) {
      from = tag.index + tag[0].length;
    } else if (depth === 0) {
      template = text.slice(from, tag.index);
      break;
    }
  }
  const blocks = (re) => [...text.matchAll(re)].map((m) => ({ attrs: m[1], body: m[2] }));

  return {
    template,
    unclosed: template === null && depth > 0,
    scripts:  blocks(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi),
    styles:   blocks(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi),
  };
}

/** The members `code` reads of `name`. */
const hookSourceRead = (name, code) => [...new Set([...code.matchAll(new RegExp(`(?<![\\w$.])${ name.replace(/\$/g, '\\$&') }\\??\\.([\\w$]+)`, 'g'))].map((m) => m[1]))];

/**
 * One import's clause as declarations that read `require(spec)`. A default import was once the whole module, so a hook
 * from then that reads `name.default`, or a member only the module has, still gets that.
 */
function hookSourceImport(clause, spec, code) {
  const from = `require(${ JSON.stringify(spec) })`;
  const def = /^([\w$]+)/.exec(clause);
  const all = /\*\s*as\s+([\w$]+)/.exec(clause);
  const named = /\{([^}]*)\}/.exec(clause);

  return [
    def && `const ${ def[1] } = ((m, used) => (m && "default" in m && !used.some((k) => k in m && !(k in Object(m.default))) ? m.default : m))(${ from }, ${ JSON.stringify(hookSourceRead(def[1], code)) });`,
    all && `const ${ all[1] } = ${ from };`,
    named && `const {${ named[1].replace(/([\w$]+)\s+as\s+([\w$]+)/g, '$1: $2') }} = ${ from };`,
  ].filter(Boolean).join(' ');
}

/**
 * ES module syntax as CommonJS `require` / `exports`, line for line, so a hook runs in `new Function` without a bundler.
 * What is exported stays declared under its own name, since the rest of the file may use it, and is put on `exports` once
 * the file has run, when it is there: an `export` in a comment or a template literal declares nothing.
 */
export function hookSourceTranspile(code) {
  const text = String(code || '');
  const exported = [];
  const out = text
    .replace(HOOK_SOURCE_IMPORT, (_m, clause, spec) => hookSourceImport(clause, spec, text))
    .replace(/^[ \t]*import\s*(['"][^'"\n]+['"])[ \t]*;?/gm, 'require($1);')
    .replace(/^[ \t]*export\s*\*\s*from\s*(['"][^'"\n]+['"])[ \t]*;?/gm, 'Object.assign(exports, require($1));')
    .replace(/^[ \t]*export\s*\{([^}]*)\}(?:\s*from\s*(['"][^'"\n]+['"]))?[ \t]*;?/gm, (_m, names, spec) => {
      const pairs = hookSourceNames(names);

      if (spec) {
        return pairs.map(([name, as]) => `exports.${ as } = require(${ spec }).${ name };`).join(' ');
      }
      exported.push(...pairs);

      return '';
    })
    .replace(/(^|;)[ \t]*export\s+default\s+/gm, '$1 module.exports.default = ')
    .replace(/(^|;)[ \t]*export\s+((?:async\s+)?function\s*\*?|class|const|let|var)\s*(?<=[\s*])([\w$]+)/gm, (_m, lead, word, name) => {
      exported.push([name, name]);

      return `${ lead } ${ word } ${ name }`;
    });

  return exported.length ? `${ out }\n;${ exported.map(([name, as]) => `if (typeof ${ name } !== "undefined") { exports.${ as } = ${ name }; }`).join(' ') }` : out;
}
