// Workbench's tooltips: Rancher's `v-clean-tooltip`, calmed (tooltip-calm.mjs), and a way to give one to an element
// that is in no template (a button built in script, a title taken from markup we do not write: native-titles.ts).
// The directive is the one the app registered, found at run time: importing the shell's own source would type-check it
// with the extension's settings, which it does not pass.
import { calmTooltips } from './tooltip-calm.mjs';

/** A screen that cannot hover (a phone): a tap there is a hover too, so tooltips only get in the way. */
export function touchOnly(): boolean {
  try {
    return window.matchMedia('(hover: none)').matches;
  } catch {
    return false;
  }
}

/** The directive the app registered, once calmed. */
let registered: any = null;

/** The app's own `clean-tooltip`, from the root Rancher keeps on `window.$globalApp`, calmed; null before there is one. */
function appDirective(): any {
  try {
    registered = registered || calmTooltips((window as any).$globalApp?.$?.appContext?.directives?.['clean-tooltip'], touchOnly) || null;
  } catch {
    // No app yet: no tooltip.
  }

  return registered;
}

/** Calm the app's own `clean-tooltip` (AppShell, before anything under it mounts). */
export function calmAppTooltips(directives: Record<string, any> | undefined): void {
  registered = calmTooltips(directives?.['clean-tooltip'], touchOnly) || registered;
}

/** Give `el` a tooltip saying `text`, or change the one it has; nothing on a touch screen. */
export function tipOn(el: Element, text: string): void {
  if (touchOnly()) {
    return;
  }
  const directive = appDirective();

  if (!directive) {
    return;
  }
  const options = (el as any).__tooltipOptions__;

  if (!options) {
    directive.mounted?.(el, { value: text, modifiers: {} });
  } else if (options.content !== text) {
    directive.updated?.(el, { value: text, oldValue: options.content, modifiers: {} });
  }
}
