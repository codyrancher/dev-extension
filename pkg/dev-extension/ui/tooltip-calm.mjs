// Calmer tooltips, for Rancher's `v-clean-tooltip` (the person, 2026-12-01: "a ton of tooltips flashing while
// navigating and typing on mobile"). Two things made them flash:
//   - A phone has no hover: a tap is sent as a hover and a focus, so every tap opened a tooltip that stayed.
//   - The directive's `updated` rebuilds a shown tooltip on every render of its component, whether or not its text
//     changed, so a focused field or a hovered button flashed on each keystroke or tick.
// So on a screen that cannot hover nothing is bound, and an update with the same text does nothing.
//
// Pure, for node tests; ui/tips.ts applies it to the directive the app registered.

/** Whether two directive values say the same thing: a string, or an options object. */
export function sameTip(a, b) {
  if (a === b) {
    return true;
  }
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return false;
  }
}

/**
 * The registered directive, changed in place once (every element bound to it reads its hooks when they run):
 * `mounted` binds nothing where `touchOnly()` says the screen cannot hover, and `updated` passes on only a change.
 *
 * @param {object|undefined} directive the app's `clean-tooltip` directive object
 * @param {() => boolean} touchOnly
 * @returns {object|undefined} the same object
 */
export function calmTooltips(directive, touchOnly) {
  if (!directive || directive.__devCalm) {
    return directive;
  }
  const { mounted, updated } = directive;

  directive.mounted = function(el, binding, ...rest) {
    if (touchOnly()) {
      return undefined;
    }

    return mounted?.call(this, el, binding, ...rest);
  };
  directive.updated = function(el, binding, ...rest) {
    if (!el?.__tooltipOptions__ || sameTip(binding?.value, binding?.oldValue)) {
      return undefined; // never bound (a touch screen), or nothing to change
    }

    return updated?.call(this, el, binding, ...rest);
  };
  directive.__devCalm = true;

  return directive;
}
