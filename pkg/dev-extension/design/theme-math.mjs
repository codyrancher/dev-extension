/**
 * Color arithmetic for the theme tokens: enough of CSS to evaluate design/tokens.css and
 * design/code-tokens.css the way a browser does, so a token edit that breaks contrast fails a node test
 * (tests/theme-tokens.test.mjs) before it reaches a page, and the page's own audit
 * (e2e/theme-contrast.mjs) measures with the same formulas.
 *
 * What it understands is what the token files use: hex colors, `rgb()`/`rgba()`, `transparent`, a
 * few names, `var(--x, fallback)`, and `color-mix(in srgb, A p%, B q%)` with CSS's own rules for missing
 * percentages and premultiplied alpha. Contrast is WCAG 2.x's.
 *
 * Plain JavaScript and no imports, so `node --test` loads it directly.
 */

const NAMED = {
  transparent: [0, 0, 0, 0], white: [255, 255, 255, 1], black: [0, 0, 0, 1], snow: [255, 250, 250, 1],
};

/** `[r, g, b, a]` (0-255, alpha 0-1) for a literal color, or null. */
export function parseColor(text) {
  const s = String(text || '').trim().toLowerCase();

  if (NAMED[s]) {
    return [...NAMED[s]];
  }
  let m = /^#([0-9a-f]{3,8})$/.exec(s);

  if (m) {
    let h = m[1];

    if (h.length === 3 || h.length === 4) {
      h = [...h].map((c) => c + c).join('');
    }
    if (h.length !== 6 && h.length !== 8) {
      return null;
    }

    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
  }
  m = /^rgba?\(([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    const num = (p, scale) => (p.endsWith('%') ? parseFloat(p) / 100 * scale : parseFloat(p));

    return [num(parts[0], 255), num(parts[1], 255), num(parts[2], 255), parts[3] === undefined ? 1 : num(parts[3], 1)];
  }

  return null;
}

/** `#rrggbb` for an opaque color (alpha dropped). */
export function toHex(c) {
  return `#${ c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('') }`;
}

/** `top` painted over `bottom`, which is opaque. */
export function over(top, bottom) {
  const a = top[3];

  return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1);
}

/** CSS `color-mix(in srgb, a pa, b pb)`: percentages as CSS normalizes them, premultiplied alpha. */
export function mix(a, pa, b, pb) {
  let p1 = pa;
  let p2 = pb;

  if (p1 === null && p2 === null) {
    p1 = p2 = 50;
  } else if (p1 === null) {
    p1 = 100 - p2;
  } else if (p2 === null) {
    p2 = 100 - p1;
  }
  const sum = p1 + p2;
  const scale = sum > 100 ? 1 : sum / 100;
  const w1 = p1 / sum;
  const w2 = p2 / sum;
  const alpha = a[3] * w1 + b[3] * w2;

  if (alpha === 0) {
    return [0, 0, 0, 0];
  }
  const rgb = [0, 1, 2].map((i) => (a[i] * a[3] * w1 + b[i] * b[3] * w2) / alpha);

  return rgb.concat(alpha * (sum > 100 ? 1 : scale));
}

/** WCAG 2.x relative luminance of an opaque color. */
export function luminance(c) {
  const f = (v) => {
    const x = v / 255;

    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

/** WCAG 2.x contrast of `fg` (composited over `bg`) against `bg`, which is opaque. */
export function contrast(fg, bg) {
  const top = fg[3] < 1 ? over(fg, bg) : fg;
  const x = luminance(top);
  const y = luminance(bg);

  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** HSL of an opaque color: hue in degrees, saturation and lightness in percent. */
export function hsl(c) {
  const [r, g, b] = c.slice(0, 3).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;

  if (d) {
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    if (h < 0) {
      h += 360;
    }
  }
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;

  return { h, s: s * 100, l: l * 100 };
}

/** Split `text` at top-level commas (not those inside parentheses). */
function splitTop(text) {
  const out = [];
  let depth = 0;
  let cur = '';

  for (const ch of text) {
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
    }
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) {
    out.push(cur.trim());
  }

  return out;
}

/**
 * The declarations of every rule in a stylesheet whose selector list includes `selector` exactly, in
 * source order: `{ '--name': 'value' }`. Comments are dropped; nested rules are not looked into.
 */
export function declarationsFor(cssText, selector) {
  const css = String(cssText).replace(/\/\*[\s\S]*?\*\//g, '');
  const out = {};
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let m;

  while ((m = rule.exec(css))) {
    const selectors = m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' '));

    if (!selectors.includes(selector)) {
      continue;
    }
    for (const decl of m[2].split(';')) {
      const at = decl.indexOf(':');

      if (at > 0) {
        const name = decl.slice(0, at).trim();

        if (name.startsWith('--')) {
          out[name] = decl.slice(at + 1).trim();
        }
      }
    }
  }

  return out;
}

/**
 * A resolver over layers of custom properties, innermost last, as an element sees them: each layer's
 * `var()` references resolve against the layers up to and including its own, the way a custom property
 * is computed on the element that declares it and inherited as a value.
 */
export function tokenResolver(layers) {
  const cache = new Map();

  const evaluate = (text, level, seen) => {
    const s = String(text).trim();
    const literal = parseColor(s);

    if (literal) {
      return literal;
    }
    let m = /^var\(\s*(--[\w-]+)\s*(?:,(.*))?\)$/s.exec(s);

    if (m) {
      const got = lookup(m[1], level, seen);

      if (got !== null) {
        return got;
      }

      return m[2] !== undefined ? evaluate(m[2], level, seen) : null;
    }
    m = /^color-mix\(\s*in\s+srgb\s*,(.*)\)$/s.exec(s);
    if (m) {
      const [a, b] = splitTop(m[1]).map((part) => {
        const pm = /^(.*?)\s+(-?[\d.]+)%$/s.exec(part) || /^(-?[\d.]+)%\s+(.*)$/s.exec(part);

        if (!pm) {
          return { color: evaluate(part, level, seen), p: null };
        }
        const numFirst = /^-?[\d.]+%/.test(part);

        return numFirst ? { color: evaluate(pm[2], level, seen), p: parseFloat(pm[1]) } : { color: evaluate(pm[1], level, seen), p: parseFloat(pm[2]) };
      });

      return a?.color && b?.color ? mix(a.color, a.p, b.color, b.p) : null;
    }

    return null;
  };

  /** The value of `name` as seen at layer `level`: its innermost declaration there or above. */
  const lookup = (name, level, seen = new Set()) => {
    for (let i = level; i >= 0; i--) {
      if (Object.prototype.hasOwnProperty.call(layers[i], name)) {
        const key = `${ name }@${ i }`;

        if (cache.has(key)) {
          return cache.get(key);
        }
        if (seen.has(key)) {
          return null;
        }
        seen.add(key);
        const value = evaluate(layers[i][name], i, seen);

        cache.set(key, value);

        return value;
      }
    }

    return null;
  };

  return {
    /** `[r, g, b, a]` for a custom property as the innermost layer sees it, or null. */
    token: (name) => lookup(name, layers.length - 1),
    /** `[r, g, b, a]` for any color expression, evaluated at the innermost layer. */
    color: (expr) => evaluate(expr, layers.length - 1, new Set()),
  };
}
