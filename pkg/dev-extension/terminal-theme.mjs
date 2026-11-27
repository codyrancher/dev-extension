/**
 * The terminal's colors, in the dashboard's theme and following it live (2026-11-27).
 *
 * xterm draws on a canvas, so it takes its colors as values once (`terminal.options.theme`) and a
 * change of the body's theme class reaches none of them: a terminal opened in dark stayed dark in a
 * light page, and the other way round. And xterm's own 16 ANSI colors are tuned for a dark ground, so
 * on Rancher's white terminal yellow and white text are 1.3:1. So the theme is built here, the ground
 * from the theme's tokens and the 16 colors from a palette per theme, and built again whenever Rancher
 * changes the body's theme class.
 *
 * The grounds are tokens (`--dev-terminal-bg`, `-fg`, `-cursor`, `-selection` in design/tokens.css).
 * The ANSI palettes are here, because xterm wants values and node tests measure them
 * (tests/theme-tokens.test.mjs). Both are the design consult's, in the syntax palette's hues
 * (design/code-tokens.css), so a diff in the terminal and in the chat use the same colors:
 * - light: the eight normal colors at 4.5:1 or more on the light ground, the bright eight at 3:1 or
 *   more. "White" in light is a mid grey, because white text on a white terminal is no text.
 * - dark: One Dark's, where xterm's own defaults left red, blue, magenta and dim text at 2.4-2.9:1.
 *   Black (0) is a background color there.
 * And `minimumContrastRatio` (TERMINAL_MIN_CONTRAST) as the net under whatever a program paints in
 * truecolor: xterm lifts any foreground to 4.5:1 against its cell.
 *
 * Plain JavaScript and no imports, so `node --test` loads it directly.
 */

/** xterm's names for the 16, in ANSI order (0 to 15). */
export const ANSI_NAMES = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
];

/** The 16 per theme, the design consult's (2026-11-27). */
export const TERMINAL_ANSI = {
  light: [
    '#1f2328', '#b4262f', '#2f6e1f', '#7a5800', '#145cb0', '#83349a', '#006c76', '#5f6470',
    '#767b86', '#c9363f', '#3c8a2c', '#9a6c00', '#2f74d0', '#9d48b8', '#0b8794', '#8b909a',
  ],
  dark: [
    '#4b5263', '#e8848b', '#98c379', '#e5c07b', '#61afef', '#cf8ae3', '#56b6c2', '#d5d6db',
    '#7f8591', '#f0a0a5', '#b4d99a', '#f0d396', '#8fc6f5', '#dcaaeb', '#86d0d9', '#fffafa',
  ],
};

/** xterm's `minimumContrastRatio`: every foreground lifted to this against its cell, truecolor included. */
export const TERMINAL_MIN_CONTRAST = 4.5;

/** Which palette a body class list asks for: Rancher puts `theme-light` or `theme-dark` on the body. */
export function terminalThemeName(className) {
  return /(^|\s)theme-light(\s|$)/.test(String(className || '')) ? 'light' : 'dark';
}

/**
 * The xterm theme for `name`, its grounds read through `token` (a CSS custom property's value, or '').
 * An empty token leaves that key out, so xterm keeps its own default rather than drawing nothing.
 */
export function terminalTheme(name, token) {
  const read = (prop) => String(token(prop) || '').trim() || undefined;
  const theme = {
    background:          read('--dev-terminal-bg'),
    foreground:          read('--dev-terminal-fg'),
    cursor:              read('--dev-terminal-cursor'),
    cursorAccent:        read('--dev-terminal-bg'),
    selectionBackground: read('--dev-terminal-selection'),
  };

  (TERMINAL_ANSI[name] || TERMINAL_ANSI.dark).forEach((color, i) => {
    theme[ANSI_NAMES[i]] = color;
  });

  return Object.fromEntries(Object.entries(theme).filter(([, v]) => v !== undefined));
}

/** The theme the page is in now, from the body's class and its computed tokens. */
export function pageTerminalTheme(doc = globalThis.document) {
  const body = doc?.body;

  if (!body) {
    return terminalTheme('dark', () => '');
  }
  const style = getComputedStyle(body);

  return terminalTheme(terminalThemeName(body.className), (prop) => style.getPropertyValue(prop));
}

/**
 * Call `apply` with the page's terminal theme whenever Rancher switches the body between light and dark,
 * and answer the stop. Only a change of theme calls it: the body's class list changes for other reasons
 * too (a modal's `overflow-hidden`), and repainting a terminal for those would be work for nothing.
 */
export function watchTerminalTheme(apply, doc = globalThis.document) {
  const body = doc?.body;

  if (!body || typeof MutationObserver === 'undefined') {
    return () => {};
  }
  let last = terminalThemeName(body.className);
  const observer = new MutationObserver(() => {
    const now = terminalThemeName(body.className);

    if (now !== last) {
      last = now;
      apply(pageTerminalTheme(doc));
    }
  });

  observer.observe(body, { attributes: true, attributeFilter: ['class'] });

  return () => observer.disconnect();
}
