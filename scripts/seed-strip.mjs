// How gen-seed.mjs makes a seed .mjs smaller, and the check that it changed nothing a program can see.
//
// The agent ConfigMap is written through Rancher's proxy, which takes 1 MiB, and most of the seed's bytes are
// comments: they are for the repository, not the pod. A file is stripped by terser with compression and mangling
// off and one statement to a line, so a stack trace from /seed still names a line a person can read. Then both
// texts are parsed and their syntax trees compared, positions and literal spellings aside: a stripped file whose
// program differs from its source in anything else is refused, and gen-seed fails rather than ship it.
import { parse } from 'acorn';
import { minify } from 'terser';

/**
 * A module's syntax tree as JSON, without what only says how it was written: offsets, a literal's spelling, and an
 * untagged template's raw text (its cooked text stays; a tag, String.raw's say, reads the raw, so a tagged one's stays).
 */
export function programShape(code) {
  const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
  const tagged = new Set();
  const mark = (node) => {
    if (node?.type === 'TaggedTemplateExpression') {
      tagged.add(node.quasi);
    }
    for (const value of Object.values(node || {})) {
      if (value && typeof value === 'object') {
        (Array.isArray(value) ? value : [value]).forEach(mark);
      }
    }
  };

  mark(tree);

  return JSON.stringify(tree, function(key, value) {
    if (key === 'start' || key === 'end' || (key === 'raw' && this.type === 'Literal')) {
      return undefined;
    }
    if (value?.type === 'TemplateLiteral' && !tagged.has(value)) {
      return { ...value, quasis: value.quasis.map((q) => ({ ...q, value: { cooked: q.value.cooked } })) };
    }

    return typeof value === 'bigint' ? `${ value }n` : value;
  });
}

/** Seed .mjs files that ship as written. None needs to: a file goes here only if stripModule refuses it. */
export const KEEP_COMMENTS = new Set([]);

/** What /seed holds for the file `name` whose source is `text`: an .mjs stripped, anything else as it is. */
export function seedCopyOf(name, text) {
  return name.endsWith('.mjs') && !KEEP_COMMENTS.has(name) ? stripModule(name, text) : Promise.resolve(text);
}

/** `text` without its comments, or a thrown error when the result is not the same program. `strip` is terser's minify. */
export async function stripModule(name, text, strip = minify) {
  const shebang = text.startsWith('#!') ? text.slice(0, text.indexOf('\n') + 1) : '';
  const out = await strip(text.slice(shebang.length), {
    module:   true,
    // Printed as the source is written: under the default (ES5) `{ a }` would come out as `{ a: a }`.
    ecma:     2022,
    compress: false,
    mangle:   false,
    format:   { comments: false, beautify: true, indent_level: 1 },
  });

  if (!out?.code) {
    throw new Error(`${ name } could not be stripped.`);
  }
  const stripped = `${ shebang }${ out.code }\n`;

  if (programShape(stripped) !== programShape(text)) {
    throw new Error(`${ name } stripped is not the same program as its source; add it to KEEP_COMMENTS.`);
  }

  return stripped;
}
