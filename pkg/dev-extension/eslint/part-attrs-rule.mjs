// lint-ui's rule that a page gives a component of ours only what it takes, as a module a test can import without
// running the linter (scripts/lint-ui.mjs runs it over every .vue file).
//
// Vue says nothing when a prop's name is wrong: it puts the value on the part's root as an attribute, and nothing is
// drawn. Five places gave UiNoticeRow `action-label` for its `action`, and "Add back" and "Try again" never showed.
//
// What a part takes is read from its own file (props, emits, and where the rest goes), and not from ui/catalog.json,
// which is written by hand. The rest goes on: to the part's root, or to wherever it binds `$attrs`; when that is a
// component, Rancher's too, what that one takes counts as well.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  babelParse, compileScript, parse, registerTS
} from '@vue/compiler-sfc';

const require = createRequire(import.meta.url);

registerTS(() => require('typescript'));

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHELL = path.join(PKG, '..', '..', 'node_modules', '@rancher', 'shell');
const ALIASES = { '@shell/': SHELL, '@components/': path.join(SHELL, 'rancher-components') };

/** What any element takes. `class`, `style`, `data-*` and `aria-*` are never asked about (`always`). */
const GLOBAL = ['id', 'title', 'role', 'tabindex', 'hidden', 'inert', 'lang', 'dir', 'draggable', 'translate', 'popover', 'contenteditable', 'spellcheck', 'accesskey'];
const MEDIA = ['src', 'controls', 'autoplay', 'loop', 'muted', 'preload', 'crossorigin'];
const TYPED = ['name', 'value', 'disabled', 'form', 'autofocus', 'required', 'readonly', 'placeholder', 'autocomplete', 'autocapitalize', 'inputmode', 'enterkeyhint', 'maxlength', 'minlength'];

/** What one kind of element takes besides. A tag that is not here takes the global ones only. */
const NATIVE = {
  a:        ['href', 'target', 'rel', 'download', 'hreflang', 'type', 'referrerpolicy'],
  audio:    MEDIA,
  button:   ['type', 'name', 'value', 'disabled', 'form', 'autofocus', 'popovertarget', 'popovertargetaction'],
  form:     ['action', 'method', 'target', 'name', 'novalidate', 'autocomplete'],
  iframe:   ['src', 'srcdoc', 'name', 'sandbox', 'allow', 'allowfullscreen', 'width', 'height', 'loading', 'referrerpolicy'],
  img:      ['src', 'srcset', 'sizes', 'alt', 'width', 'height', 'loading', 'decoding', 'crossorigin', 'referrerpolicy'],
  input:    [...TYPED, 'type', 'checked', 'list', 'min', 'max', 'step', 'pattern', 'size', 'multiple', 'accept'],
  label:    ['for'],
  li:       ['value'],
  ol:       ['start', 'reversed', 'type'],
  select:   ['name', 'disabled', 'form', 'autofocus', 'required', 'multiple', 'size'],
  svg:      ['width', 'height', 'viewbox', 'fill', 'stroke', 'xmlns', 'focusable', 'preserveaspectratio'],
  td:       ['colspan', 'rowspan', 'headers'],
  textarea: [...TYPED, 'rows', 'cols', 'wrap'],
  th:       ['colspan', 'rowspan', 'headers', 'scope'],
  time:     ['datetime'],
  video:    [...MEDIA, 'poster', 'playsinline', 'width', 'height'],
};

/** Events of the page that reach any element, by themselves or from what is in it. */
const DOM_EVENTS = /^(click|dblclick|auxclick|contextmenu|mouse(down|up|move|over|out|enter|leave)|pointer(down|up|move|over|out|enter|leave|cancel)|gotpointercapture|lostpointercapture|touch(start|end|move|cancel)|key(down|up|press)|focusin|focusout|(before)?input|change|submit|reset|invalid|wheel|scroll|scrollend|drag(start|end|enter|leave|over)?|drop|copy|cut|paste|composition(start|update|end)|animation(start|end|iteration|cancel)|transition(run|start|end|cancel)|select|toggle|beforetoggle)$/;
/** Events that stay on the element they are about: heard on a root only when the root is such an element. */
const OWN_EVENTS = { focus: ['a', 'button', 'input', 'select', 'textarea', 'iframe'], blur: ['a', 'button', 'input', 'select', 'textarea', 'iframe'], load: ['iframe', 'img'], error: ['img', 'audio', 'video'] };
const MEDIA_EVENTS = /^(play|playing|pause|ended|timeupdate|volumechange|seeking|seeked|canplay|canplaythrough|loadeddata|loadedmetadata|durationchange|ratechange|waiting|stalled|suspend|emptied|abort|progress)$/;

/** Props Rancher warns of on the console and will take away. A part that draws its button has a prop of its own for each. */
const PAST = { 'RcButton.vue': ['small', 'primary', 'secondary', 'tertiary', 'link', 'multiAction', 'ghost'] };

const camel = (name) => name.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const pascal = (name) => camel(name).replace(/^\w/, (c) => c.toUpperCase());
const always = (name) => ['key', 'ref', 'ref_for', 'ref_key', 'is', 'slot', 'class', 'style'].includes(name) || /^(data|aria)-/.test(name);

const isFile = (file) => fs.existsSync(file) && fs.statSync(file).isFile();

/** The file an import names, from the file it stands in; '' for a package, whose parts are not ours to read. */
function fileOf(from, source) {
  const alias = Object.keys(ALIASES).find((start) => source.startsWith(start));
  const base = alias ? path.join(ALIASES[alias], source.slice(alias.length)) : source.startsWith('.') ? path.resolve(path.dirname(from), source) : '';

  return base ? ['', '.vue', '.ts', '.js', '.mjs', '/index.ts', '/index.vue', '/index.js'].map((end) => base + end).find(isFile) || '' : '';
}

function programOf(code) {
  return babelParse(code, { sourceType: 'module', plugins: ['typescript'] }).program;
}

/** The imports of a script: `{ local: { source, name } }`, `name` being 'default' or what the module calls it. */
function importsOf(program) {
  const out = {};

  for (const node of program.body.filter((n) => n.type === 'ImportDeclaration')) {
    for (const s of node.specifiers) {
      out[s.local.name] = { source: node.source.value, name: s.type === 'ImportDefaultSpecifier' ? 'default' : s.imported?.name || '*' };
    }
  }

  return out;
}

const modules = new Map();

/** The .vue file behind the export `name` of the module `file`, through its re-exports; '' when it is something else. */
function exported(file, name) {
  if (!file || file.endsWith('.vue')) {
    return file;
  }
  if (!modules.has(file)) {
    modules.set(file, programOf(fs.readFileSync(file, 'utf8')));
  }
  const program = modules.get(file);
  const imports = importsOf(program);

  for (const node of program.body) {
    if (node.type === 'ExportNamedDeclaration') {
      const spec = node.specifiers.find((s) => s.exported?.name === name);

      if (spec) {
        return node.source ? exported(fileOf(file, node.source.value), spec.local.name) : component(file, imports, spec.local.name);
      }
    }
    if (node.type === 'ExportDefaultDeclaration' && name === 'default' && node.declaration.type === 'Identifier') {
      return component(file, imports, node.declaration.name);
    }
  }
  for (const node of program.body.filter((n) => n.type === 'ExportAllDeclaration')) {
    const found = exported(fileOf(file, node.source.value), name);

    if (found) {
      return found;
    }
  }

  return '';
}

/** The .vue file a script's own name for a component stands for. */
function component(file, imports, local) {
  return imports[local] ? exported(fileOf(file, imports[local].source), imports[local].name) : '';
}

const keyOf = (node) => node.key?.name ?? node.key?.value;
const member = (object, name) => object?.properties.find((p) => keyOf(p) === name);
const valueOf = (object, name) => member(object, name)?.value;

/** An object as it is written, or inside a call round it (`defineComponent`, `Object.assign`'s last). */
function objectIn(node) {
  const object = node?.type === 'CallExpression' ? node.arguments[node.arguments.length - 1] : node;

  return object?.type === 'ObjectExpression' ? object : null;
}

/** The object a script exports as its component. */
function optionsOf(program) {
  return objectIn(program.body.find((n) => n.type === 'ExportDefaultDeclaration')?.declaration);
}

/** The names an option lists (`props`, `emits`), as an array or as an object's keys; null when one cannot be read. */
function namesIn(node) {
  if (!node) {
    return [];
  }
  const list = node.type === 'ArrayExpression' ? node.elements.map((e) => e?.value) : node.type === 'ObjectExpression' ? node.properties.map(keyOf) : [undefined];

  return list.every((name) => typeof name === 'string') ? list : null;
}

/** A mixin's own options, from the module its name is imported from. */
function mixinOf(file, imports, node) {
  const from = imports[node?.name] && fileOf(file, imports[node.name].source);

  if (!from || from.endsWith('.vue')) {
    return null;
  }
  const program = programOf(fs.readFileSync(from, 'utf8'));
  const { name } = imports[node.name];
  const made = program.body.flatMap((n) => (n.type === 'ExportNamedDeclaration' && n.declaration?.declarations) || []).find((d) => d.id.name === name)?.init;

  return name === 'default' ? optionsOf(program) : objectIn(made);
}

const directive = (el, name, arg) => el.props.find((p) => p.type === 7 && p.name === name && (p.arg?.content || '') === (arg || ''));

function walk(node, visit) {
  if (node.type === 1) {
    visit(node);
  }
  (node.children || []).forEach((child) => typeof child === 'object' && walk(child, visit));
}

/**
 * What the element of a part's template that gets its attributes is: `tags` of the page, `files` of components, or
 * `unread` when neither can be told. `chosenBy` is the prop a page names the tag with (`as`).
 */
function targetOf(el, part) {
  const found = { tags: [], files: [], chosenBy: '', unread: false };
  const name = (text) => {
    const file = part.components[text] || part.components[pascal(text)];

    if (file) {
      found.files.push(file);
    } else if (['router-link', 'RouterLink'].includes(text)) {
      found.tags.push('router-link');
    } else if (/^[a-z][a-z0-9]*$/.test(text)) {
      found.tags.push(text);
    } else {
      found.unread = true;
    }
  };

  if (el.tag !== 'component') {
    name(el.tag);

    return found;
  }
  // `<component :is="as">`: the tags its prop allows, or the ones its computed can answer.
  const is = directive(el, 'bind', 'is')?.exp?.content || '';
  const said = /^\w+$/.test(is) ? part.text(is) : is;

  found.chosenBy = part.isProp(is) ? is : '';
  const words = [...said.matchAll(/'([a-z][a-z0-9-]*)'|`(h)\$\{|\b([A-Z]\w+)\b/g)].map((m) => m[1] || (m[2] && 'h1') || m[3]);

  words.filter((word) => !/^[A-Z]/.test(word) || part.components[word]).forEach(name);
  // A computed that answers another prop when it has nothing of its own (`this.to ? 'router-link' : this.as`).
  [...said.matchAll(/:\s*this\.(\w+);/g)].forEach(([, prop]) => [...part.text(prop).matchAll(/'([a-z][a-z0-9-]*)'/g)].forEach((m) => name(m[1])));
  found.unread ||= !found.tags.length && !found.files.length;

  return found;
}

const parts = new Map();

/** What the component in `file` takes: `{ props, events, tags, chosenBy, unread }`, with those of what its attributes go on to. */
export function takenBy(file) {
  if (parts.has(file)) {
    return parts.get(file);
  }
  const taken = { props: new Set(), events: new Set(), tags: new Set(), chosenBy: new Set(), unread: false };

  parts.set(file, taken);
  const { descriptor } = parse(fs.readFileSync(file, 'utf8'), { filename: file });
  const { script, scriptSetup, template } = descriptor;
  let code = script?.content || '';

  if (scriptSetup) {
    // Rancher's own may declare their props by type: Vue's compiler writes those out as options.
    code = compileScript(descriptor, { id: 'part', fs: { fileExists: isFile, readFile: (f) => (isFile(f) ? fs.readFileSync(f, 'utf8') : undefined) } }).content;
  }
  const program = programOf(code);
  const imports = importsOf(program);
  const options = optionsOf(program);

  if (!options) {
    taken.unread = true;

    return taken;
  }
  const mixins = (valueOf(options, 'mixins')?.elements || []).map((node) => mixinOf(file, imports, node));

  for (const object of [options, ...mixins]) {
    const props = object && namesIn(valueOf(object, 'props'));
    const events = object && namesIn(valueOf(object, 'emits'));

    taken.unread ||= !props || !events;
    (props || []).forEach((name) => taken.props.add(camel(name)));
    (events || []).forEach((name) => taken.events.add(camel(name)));
  }
  // An attribute a part reads by name is one it takes (UiTable's `sub-expand-column`).
  for (const [, dotted, quoted] of `${ code }\n${ template?.content || '' }`.matchAll(/\$attrs(?:\?)?(?:\.(\w+)|\['([\w-]+)'\])/g)) {
    if (dotted !== 'filter') {
      taken.props.add(camel(dotted || quoted));
    }
  }
  if (!template) {
    return taken;
  }
  const text = (name) => {
    const node = member(valueOf(options, 'computed'), name) || member(valueOf(options, 'props'), name);

    return node ? code.slice(node.start, node.end) : '';
  };
  const registered = valueOf(options, 'components')?.properties || [];
  const components = Object.fromEntries([...Object.keys(imports).map((name) => [name, name]), ...registered.map((p) => [keyOf(p), p.value?.name])]
    .map(([name, local]) => [name, component(file, imports, local)]).filter(([, found]) => found.endsWith('.vue')));
  const part = { components, text, isProp: (name) => !!member(valueOf(options, 'props'), name) };
  const targets = [];

  walk(template.ast, (el) => {
    const bound = directive(el, 'bind')?.exp?.content || '';

    if (bound.includes('$attrs') || (/^\w+$/.test(bound) && text(bound).includes('$attrs'))) {
      targets.push(el);
    }
  });
  if (valueOf(options, 'inheritAttrs')?.value !== false) {
    const roots = template.ast.children.filter((n) => n.type === 1);

    // Several roots at once get nothing, and neither does what is drawn elsewhere (Teleport) or by the page (slot).
    if (roots.every((el, i) => !i || directive(el, 'else') || directive(el, 'else-if'))) {
      targets.push(...roots.filter((el) => !['slot', 'Teleport', 'teleport'].includes(el.tag)));
    }
  }
  for (const el of targets) {
    const target = targetOf(el, part);

    taken.unread ||= target.unread;
    target.tags.forEach((tag) => taken.tags.add(tag));
    if (target.chosenBy) {
      taken.chosenBy.add(target.chosenBy);
    }
    // An element the keyboard can stand on hears its own focus, whatever its tag.
    if (directive(el, 'bind', 'tabindex') || el.props.some((p) => p.type === 6 && p.name === 'tabindex')) {
      ['focus', 'blur'].forEach((name) => taken.events.add(name));
    }
    for (const inner of target.files) {
      const next = takenBy(inner);
      const left = PAST[path.basename(inner)] || [];

      taken.unread ||= next.unread;
      ['props', 'events', 'tags', 'chosenBy'].forEach((kind) => [...next[kind]].filter((name) => !left.includes(name)).forEach((name) => taken[kind].add(name)));
    }
  }
  if (taken.tags.has('router-link')) {
    ['to', 'replace', 'activeClass', 'exactActiveClass', 'custom', 'ariaCurrentValue', 'viewTransition'].forEach((name) => taken.props.add(name));
    taken.tags.add('a');
  }

  return taken;
}

/** `taken` for one use of a part: with the tags its own `as="button"` names. One that cannot be read here may be any. */
function usedAs(taken, el) {
  const chosen = el.props.filter((p) => taken.chosenBy.has(camel(p.type === 6 ? p.name : (p.name === 'bind' && p.arg?.content) || '')));

  if (!chosen.length) {
    return taken;
  }
  const tags = chosen.flatMap((p) => (p.type === 6 ? [p.value?.content || ''] : [...(p.exp?.content || '').matchAll(/'([a-z][a-z0-9]*)'/g)].map((m) => m[1])));

  return { ...taken, tags: new Set([...taken.tags, ...tags]), unread: taken.unread || !tags.length };
}

function takesProp(taken, name) {
  const plain = name.toLowerCase().replace(/-/g, '');

  return taken.unread || taken.props.has(camel(name)) || (taken.tags.size > 0 && GLOBAL.includes(plain)) || [...taken.tags].some((tag) => (NATIVE[tag] || []).includes(plain));
}

function takesEvent(taken, name) {
  const tags = [...taken.tags];

  return taken.unread || taken.events.has(camel(name)) || taken.props.has(camel(`on-${ name }`)) ||
    (tags.length > 0 && DOM_EVENTS.test(name)) || tags.some((tag) => (OWN_EVENTS[name] || []).includes(tag) || (['audio', 'video'].includes(tag) && MEDIA_EVENTS.test(name)));
}

/** The keys of an object written in place (`v-bind="{ … }"`, `v-on="{ … }"`): what cannot be read there is left out. */
function keysHere(content) {
  try {
    const { expression } = programOf(`(${ content })`).body[0];

    return expression.type === 'ObjectExpression' ? expression.properties.map(keyOf).filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

/** What one attribute of a tag hands over: `{ prop }` or `{ event }`, for as many as it says. */
function handed(p) {
  if (p.type === 6) {
    return [{ prop: p.name }];
  }
  if (p.arg && !p.arg.isStatic) {
    return [];
  }
  const arg = p.arg?.content || '';

  if (p.name === 'bind') {
    return (arg ? [arg] : keysHere(p.exp?.content || '')).map((name) => (/^on[A-Z]/.test(name) ? { event: name[2].toLowerCase() + name.slice(3) } : { prop: name }));
  }
  if (p.name === 'on') {
    return (arg ? [arg] : keysHere(p.exp?.content || '')).filter((name) => !/^(vue:|vnode)/.test(name)).map((name) => ({ event: name }));
  }

  return p.name === 'model' ? [{ prop: arg || 'modelValue' }, { event: `update:${ arg || 'modelValue' }` }] : [];
}

/** Whether a component is written in this package: Rancher's own are read for what they take, and never asked about. */
const ours = (file) => !path.relative(PKG, file).startsWith('..');

/** Everything the .vue file `file` (absolute) hands a component of ours that it does not take: a part of ui/, or a page's own. */
export function partAttrIssues(file, src = fs.readFileSync(file, 'utf8')) {
  const { descriptor } = parse(src, { filename: file });

  if (!descriptor.template?.ast) {
    return [];
  }
  const program = programOf(`${ descriptor.script?.content || '' }\n${ descriptor.scriptSetup?.content || '' }`);
  const imports = importsOf(program);
  const names = { ...Object.fromEntries(Object.keys(imports).map((name) => [name, name])), ...Object.fromEntries((valueOf(optionsOf(program), 'components')?.properties || []).map((p) => [keyOf(p), p.value?.name])) };
  const issues = [];

  walk(descriptor.template.ast, (el) => {
    const local = names[el.tag] || names[pascal(el.tag)];
    const part = local ? component(file, imports, local) : '';

    if (!part || !ours(part)) {
      return;
    }
    const taken = usedAs(takenBy(part), el);

    for (const p of el.props) {
      for (const { prop, event } of handed(p)) {
        if (event ? takesEvent(taken, event) : always(prop) || takesProp(taken, prop)) {
          continue;
        }
        const has = [...(event ? taken.events : taken.props)].sort().join(', ') || 'none';

        issues.push({
          line:    p.loc.start.line,
          col:     p.loc.start.column,
          rule:    event ? 'dev/part-event' : 'dev/part-prop',
          message: event ? `${ el.tag } has no event "${ event }", so this is never called; it has: ${ has }` : `${ el.tag } has no prop "${ prop }"; it takes: ${ has }`,
        });
      }
    }
  });

  return issues;
}
