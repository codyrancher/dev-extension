// ESLint plugin + shared rule engine for pkg/dev-extension/ui/ architecture enforcement.
//
// Rules:
//   - dev-ui/no-raw-html-elements : forbids raw HTML tags outside ui/
//   - dev-ui/no-component-styles  : forbids <style> blocks outside ui/
//   - dev-ui/no-inline-style      : forbids style/:style/class/:class attributes outside ui/
//   - dev-ui/no-domain-in-ui      : forbids domain imports and hardcoded colors inside ui/
//   - dev-ui/import-from-ui       : forbids a feature file importing Rancher's RcButton or Banner, or the
//                                   library's SplitButton.vue or DevModal.vue by path (workspace design, 2026-11-27)

const HTML_REPLACEMENTS = {
  div:      'Stack, Row, Grid, or Box',
  span:     'UiText or UiBadge',
  p:        'UiText (as="p")',
  h1:       'UiHeading (:level="1") or PageHeader',
  h2:       'UiHeading (:level="2")',
  h3:       'UiHeading (:level="3")',
  h4:       'UiHeading (:level="4")',
  h5:       'UiHeading (:level="5")',
  h6:       'UiHeading (:level="6")',
  a:        'UiLink',
  'router-link': 'UiLink',
  button:   'UiButton or UiIconButton',
  input:    'UiInput or UiCheckbox',
  textarea: 'UiTextarea',
  select:   'LabeledSelect or a ui/base picker',
  label:    'UiField or UiText',
  hr:       'Divider',
  i:        'UiIcon',
  code:     'UiCode',
  pre:      'UiCode (block)',
  table:    'UiTable',
  section:  'Section or Box',
  header:   'PageHeader or Box',
  footer:   'Box or Row',
  nav:      'Box (as="nav")',
  main:     'Page or Box (as="main")',
  aside:    'Box (as="aside")',
  article:  'Card or Box (as="article")',
  form:     'Box (as="form")',
  ul:       'Stack',
  ol:       'Stack',
  li:       'Row or Box',
  strong:   'UiText (weight="bold")',
  em:       'UiText (as="em")',
  small:    'UiText (size="sm")',
};

const VUE_BUILTINS = new Set([
  'template', 'slot', 'component', 'transition', 'transition-group', 'keep-alive', 'teleport', 'suspense',
]);

const DOMAIN_IMPORT_RE = /(?:from\s+['"]|import\s*\(\s*['"])\.\.?\/.*(?:api|github|reviews|workspace|rancher|jira|strata|focus|prefs|events|recent|agent|chat|pod|lte|certs|secrets|my-work|pages\/)/i;
const HARDCODED_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/;

function lineCol(source, index) {
  const before = source.slice(0, index);
  const lines = before.split('\n');

  return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

function extractBlock(source, tag) {
  const openRe = new RegExp(`<${ tag }\\b[^>]*>`, 'g');
  const closeRe = new RegExp(`</${ tag }>`, 'g');
  const open = openRe.exec(source);

  if (!open) {
    return null;
  }
  const start = open.index + open[0].length;
  let lastClose = null;
  let m;

  while ((m = closeRe.exec(source))) {
    if (m.index >= start) {
      lastClose = m;
    }
  }
  if (!lastClose) {
    return null;
  }

  return {
    content: source.slice(start, lastClose.index),
    start,
    openIndex: open.index,
  };
}

/**
 * Inspect one `.vue` file outside `ui/` for architectural violations.
 * @param {string} relPath Path relative to pkg/dev-extension/
 * @param {string} source  Full file contents
 * @returns {Array<{ rule: string, line: number, col: number, message: string }>}
 */
function checkAppVueFile(relPath, source) {
  const violations = [];

  // 1. No <style> blocks
  const styleMatch = /<style\b[^>]*>/i.exec(source);

  if (styleMatch) {
    const loc = lineCol(source, styleMatch.index);

    violations.push({
      rule:    'dev-ui/no-component-styles',
      line:    loc.line,
      col:     loc.col,
      message: `${ relPath } defines a <style> block; all styling must live inside pkg/dev-extension/ui/.`,
    });
  }

  // 2. Inspect <template> for raw HTML tags and inline style/class attributes
  const tpl = extractBlock(source, 'template');

  if (tpl) {
    // Strip HTML comments while preserving newlines for accurate line numbers
    const clean = tpl.content.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
    // Match tags properly without tripping on `<...>` inside quoted attribute values.
    const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+(?:[^>"'\s=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?))*)\s*\/?>/g;
    let m;

    while ((m = tagRe.exec(clean))) {
      const tag = m[1];
      const attrs = m[2] || '';
      const absIdx = tpl.start + m.index;
      const loc = lineCol(source, absIdx);

      if (!VUE_BUILTINS.has(tag)) {
        // Lowercase or kebab-case tags (other than Vue built-ins) are raw HTML or non-PascalCase elements
        if (/^[a-z]/.test(tag)) {
          const hint = HTML_REPLACEMENTS[tag] ? ` Use ${ HTML_REPLACEMENTS[tag] } from '../ui' instead.` : ' Compose from pkg/dev-extension/ui/ components instead.';

          violations.push({
            rule:    'dev-ui/no-raw-html-elements',
            line:    loc.line,
            col:     loc.col,
            message: `Raw element <${ tag }> is forbidden outside ui/.${ hint }`,
          });
        }
      }

      // Check for style, :style, v-bind:style, class, :class, v-bind:class
      const attrRe = /\s((?::|v-bind:)?(?:style|class))\s*=/g;
      let am;

      while ((am = attrRe.exec(attrs))) {
        const aloc = lineCol(source, absIdx + m[1].length + 1 + am.index + 1);

        violations.push({
          rule:    'dev-ui/no-inline-style',
          line:    aloc.line,
          col:     aloc.col,
          message: `Attribute "${ am[1] }" is forbidden outside ui/; pass layout/variant props to ui/ components instead.`,
        });
      }
    }
  }

  return violations;
}

/**
 * Inspect one file inside `pkg/dev-extension/ui/` for library hygiene.
 * @param {string} relPath Path relative to pkg/dev-extension/
 * @param {string} source  Full file contents
 * @returns {Array<{ rule: string, line: number, col: number, message: string }>}
 */
function checkUiLibraryFile(relPath, source) {
  const violations = [];

  // 1. No domain/app imports inside ui/
  const importMatch = DOMAIN_IMPORT_RE.exec(source);

  if (importMatch) {
    const loc = lineCol(source, importMatch.index);

    violations.push({
      rule:    'dev-ui/no-domain-in-ui',
      line:    loc.line,
      col:     loc.col,
      message: `ui/ library file ${ relPath } must not import domain/app modules (${ importMatch[0].trim() }).`,
    });
  }

  // 2. No hardcoded hex/rgb colors inside ui/ <style> blocks
  if (relPath.endsWith('.vue')) {
    const style = extractBlock(source, 'style');

    if (style) {
      const noComments = style.content
        .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, (c) => ' '.repeat(c.length));
      const colorMatch = HARDCODED_COLOR_RE.exec(noComments);

      if (colorMatch) {
        const loc = lineCol(source, style.start + colorMatch.index);

        violations.push({
          rule:    'dev-ui/no-domain-in-ui',
          line:    loc.line,
          col:     loc.col,
          message: `Hardcoded color "${ colorMatch[0] }" in ${ relPath }; use CSS custom properties (var(--...)) from ui/tokens.`,
        });
      }
    }
  }

  return violations;
}

function makeEslintRule(ruleName, checker) {
  return {
    meta: {
      type: 'problem',
      docs: { description: `Dev extension UI library rule: ${ ruleName }` },
      schema: [],
    },
    create(context) {
      const filename = String(context.getFilename ? context.getFilename() : context.filename || '').replace(/\\/g, '/');
      const idx = filename.indexOf('pkg/dev-extension/');

      if (idx < 0 || !filename.endsWith('.vue')) {
        return {};
      }
      const rel = filename.slice(idx + 'pkg/dev-extension/'.length);

      return {
        Program() {
          const text = context.getSourceCode ? context.getSourceCode().getText() : context.sourceCode.getText();
          const issues = checker(rel, text).filter((v) => v.rule === ruleName);

          for (const v of issues) {
            context.report({
              loc:     { line: v.line, column: v.col - 1 },
              message: v.message,
            });
          }
        },
      };
    },
  };
}

// ── workspace design (2026-11-27) ──
// A feature file that imports Rancher's button or banner, or a library component by its file, passes every
// markup rule and still bypasses the catalog: PrButton grew out of that, and the rail drew ten RcButtons the
// library could not restyle. Feature files take UiButton, UiBanner, UiSplitButton and UiModal from '../ui'.
const LIBRARY_BYPASS = [
  { re: /from\s+['"]@components\/RcButton['"]/, use: 'UiButton' },
  { re: /from\s+['"]@components\/Banner['"]/, use: 'UiBanner' },
  { re: /from\s+['"][^'"]*\/SplitButton\.vue['"]/, use: 'UiSplitButton' },
  { re: /from\s+['"][^'"]*\/DevModal\.vue['"]/, use: 'UiModal' },
];

/**
 * Inspect a feature file's imports (pages/, components/ and the resource views; .vue or .ts) for a way
 * round the library. `librarySources` are the catalog's own sources (components/DevModal.vue, ...), which
 * are the library and may import what they wrap.
 * @returns {Array<{ rule: string, line: number, col: number, message: string }>}
 */
function checkLibraryImports(relPath, source, librarySources = new Set()) {
  if (relPath.startsWith('ui/') || librarySources.has(relPath)) {
    return [];
  }
  const violations = [];
  const lines = source.split('\n');

  lines.forEach((text, i) => {
    if (!/^\s*import\b/.test(text) && !/^\s*\}\s*from\b/.test(text)) {
      return;
    }
    // A shim that must hand out Rancher's own module under its own name says why, on the line.
    if (/\/\/ ui-lint-allow: \S/.test(text)) {
      return;
    }
    for (const { re, use } of LIBRARY_BYPASS) {
      if (re.test(text)) {
        violations.push({
          rule:    'dev-ui/import-from-ui',
          line:    i + 1,
          col:     1,
          message: `${ relPath } imports around the component library; import ${ use } from '../ui' instead.`,
        });
      }
    }
  });

  return violations;
}

module.exports = {
  checkLibraryImports,
  HTML_REPLACEMENTS,
  checkAppVueFile,
  checkUiLibraryFile,
  rules: {
    'no-raw-html-elements': makeEslintRule('dev-ui/no-raw-html-elements', (rel, src) => (rel.startsWith('ui/') || rel.startsWith('design/') ? [] : checkAppVueFile(rel, src))),
    'no-component-styles':  makeEslintRule('dev-ui/no-component-styles', (rel, src) => (rel.startsWith('ui/') || rel.startsWith('design/') ? [] : checkAppVueFile(rel, src))),
    'no-inline-style':      makeEslintRule('dev-ui/no-inline-style', (rel, src) => (rel.startsWith('ui/') || rel.startsWith('design/') ? [] : checkAppVueFile(rel, src))),
    'no-domain-in-ui':      makeEslintRule('dev-ui/no-domain-in-ui', (rel, src) => (rel.startsWith('ui/') ? checkUiLibraryFile(rel, src) : [])),
  },
};
