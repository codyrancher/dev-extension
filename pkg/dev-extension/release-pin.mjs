// The release pin (agents/docs/live-dev/plan.md §9, "Phase 5a, as built" and "Phase 5c, as built"): a ConfigMap
// `dev-system/dev-release` whose `pin` key names a release. Every installer that orders by version reads it before it
// writes, as api.ts's installPinned: no pin keeps today's rule; a pin naming another release makes that installer
// write nothing; and since Phase 5c a pin naming this tab's own release lets it write over a *later* release's stamp
// (api.ts pinnedHere), which is what puts the pinned release back. Without a pin a rollback could not happen at all,
// because the version order stops an older bundle from putting older source back; with one, a newer tab cannot
// overwrite the pinned state either.
//
// The rules only, so node's tests and the page share them: api.ts reads the ConfigMap once a page load, Settings and
// the Dev menu's Live section say what was read. Plain JavaScript with no imports, as live-menu.mjs needs.

/** Where the pin is: the namespace and the ConfigMap's name. */
export const RELEASE_PIN_NAMESPACE = 'dev-system';
export const RELEASE_PIN_NAME = 'dev-release';

/** The key that names the pinned release; `reason` and `at` beside it say why and when, for a person. */
export const RELEASE_PIN_KEY = 'pin';

/**
 * What a read of the ConfigMap found: `{ state, pin, reason, at, why }`. `state` is `pin` when the key names a release,
 * `none` when the ConfigMap or its key is absent or empty. Words beyond the version are trimmed off, never guessed at.
 */
export function releasePinOf(configMap) {
  const data = configMap && typeof configMap === 'object' && configMap.data && typeof configMap.data === 'object' ? configMap.data : {};
  const pin = String(data[RELEASE_PIN_KEY] || '').trim();

  if (!pin) {
    return {
      state: 'none', pin: '', reason: '', at: '', why: `${ RELEASE_PIN_NAME } names no release`,
    };
  }

  return {
    state: 'pin', pin, reason: String(data.reason || '').trim(), at: String(data.at || '').trim(), why: '',
  };
}

/**
 * What a read that failed means. A 404 is an answer, no pin; anything else is a pin that could not be read, which is
 * also taken as no pin (installs keep today's rule) and said, so that a person who set one can see why it held nothing.
 */
export function releasePinUnread(error) {
  const status = Number(error && error.status) || 0;

  if (status === 404) {
    return {
      state: 'none', pin: '', reason: '', at: '', why: `no ${ RELEASE_PIN_NAMESPACE }/${ RELEASE_PIN_NAME }`,
    };
  }

  return {
    state: 'unreadable', pin: '', reason: '', at: '', why: String((error && error.message) || error || 'no answer').slice(0, 200),
  };
}

/** Whether the pin keeps a tab of release `ours` from installing: it names a release, and not this one. */
export function releasePinStops(pin, ours) {
  return !!pin && pin.state === 'pin' && pin.pin !== String(ours || '');
}

/**
 * Whether the pin names release `ours` (Phase 5c): then a tab of it installs over a later release's stamp, since a
 * pin on an older release is a rollback to it, and the version order would otherwise keep the later release's objects.
 */
export function releasePinHere(pin, ours) {
  return !!pin && pin.state === 'pin' && !!ours && pin.pin === String(ours);
}

/**
 * The sentence Settings and the product's log say about the pin, for a tab of release `ours`. A pin's reason and time
 * follow it when the pin has them.
 */
export function releasePinLine(pin, ours) {
  if (!pin) {
    return 'Reading the release pin...';
  }
  if (pin.state === 'unreadable') {
    return `The release pin could not be read (${ pin.why }), so installs follow the version order.`;
  }
  if (pin.state !== 'pin') {
    return 'No release pin: installs follow the version order.';
  }
  const said = [pin.reason, pin.at ? `set ${ pin.at }` : ''].filter(Boolean).join(', ');
  const why = said ? ` (${ said })` : '';

  return releasePinStops(pin, ours) ? `Pinned to ${ pin.pin }${ why }: this tab runs ${ ours }, so it installs nothing.` : `Pinned to ${ pin.pin }, this release${ why }: its installs put it back over any later release's.`;
}

/**
 * What the Dev menu's Live section says, in a few words, or '' with no pin. A live tab never installs, so it is told
 * only what is pinned.
 */
export function releasePinShort(pin, ours, live = false) {
  if (!pin || pin.state !== 'pin') {
    return '';
  }
  if (live) {
    return `release pinned to ${ pin.pin }`;
  }

  return releasePinStops(pin, ours) ? `pinned to ${ pin.pin } · this tab installs nothing` : `pinned to ${ pin.pin }, this release`;
}

/** How long a 404 on dev-release suppresses repeated reads in the same tab (cleared on any write or explicit check). */
export const RELEASE_RECORD_ABSENT_KEY = 'dev.release-record.absent';
export const RELEASE_RECORD_ABSENT_TTL_MS = 5 * 60_000;

/** Whether this tab recently saw a 404 for the release record ConfigMap (always false where sessionStorage is absent). */
export function releaseRecordRecentlyAbsent(now = Date.now()) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return false;
    }
    const at = Number(window.sessionStorage.getItem(RELEASE_RECORD_ABSENT_KEY)) || 0;

    return at > 0 && now - at < RELEASE_RECORD_ABSENT_TTL_MS;
  } catch {
    return false;
  }
}

/** Remember or clear that the release record ConfigMap does not exist yet on this cluster. */
export function noteReleaseRecordAbsent(absent, now = Date.now()) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return;
    }
    if (absent) {
      window.sessionStorage.setItem(RELEASE_RECORD_ABSENT_KEY, String(now));
    } else {
      window.sessionStorage.removeItem(RELEASE_RECORD_ABSENT_KEY);
    }
  } catch {
    // Private-mode or quota refusals simply fall back to reading normally.
  }
}
