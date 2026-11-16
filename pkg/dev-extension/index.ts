/*
 * The entry gate (docs/live-dev/plan.md §6.3): which of this package's two bundles starts on a page.
 *
 * Rancher loads the released bundle on every page and, while an experiment holds the live slot, the
 * live build of the same package beside it. This file decides, and imports nothing that does anything
 * when evaluated: the product is main.ts, reached only by the `require` below, and webpack evaluates a
 * module on its first `require`. So a bundle that steps aside has run this file and channel.ts, and
 * nothing else of its own - no stylesheet, no timer, no installer. channel.ts says how the decision is
 * made; this is only where each build asks it.
 *
 * `CHANNEL` is fixed when the bundle is compiled: 'stable' in a release, 'live' only in the
 * extension-live tool's builds.
 */
import type { IPlugin } from '@shell/core/types';
import {
  CHANNEL, liveMayStart, noteLiveFailure, stableMayStart,
} from './channel';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function(plugin: IPlugin, internal?: any): void {
  if (CHANNEL === 'live') {
    // The served wrapper has already given a stable tab an empty plugin; this is the second line.
    if (!liveMayStart(internal)) {
      return;
    }
    try {
      require('./main').default(plugin);
    } catch (e) {
      // The stable gate reads this and gives the page back to stable; the shell records the throw as
      // "Could not initialize plugin" and leaves this plugin unapplied.
      noteLiveFailure(e);
      throw e;
    }

    return;
  }

  if (stableMayStart(internal)) {
    require('./main').default(plugin);
  }
}
