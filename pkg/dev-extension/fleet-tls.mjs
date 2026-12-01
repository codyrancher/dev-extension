// Whether Fleet's agents can trust this Rancher's certificate, from two of Rancher's settings. With `agent-tls-mode`
// set to `strict`, an agent trusts only the certificate authority in `cacerts`, and Rancher leaves `cacerts` empty
// when its own certificate comes from a public authority (Let's Encrypt, say). Then no agent can register: Fleet never
// applies a Bundle, and a workspace waits for a namespace that never comes. `system-store` lets agents use the
// system's trusted roots instead, which is what a publicly signed certificate needs.
//
// Plain JavaScript with no imports; every top-level name starts with `fleetTls` or `FLEET_TLS_`.

/** A Rancher setting's effective value: what it was set to, else its default; '' for none or an unread one. */
export function fleetTlsSetting(setting) {
  if (!setting || typeof setting !== 'object' || 'error' in setting) {
    return '';
  }

  return String(setting.value || setting.default || '').trim();
}

/**
 * Whether Fleet's agents are left with nothing to trust Rancher with: `agent-tls-mode` is strict and `cacerts` is empty.
 * False when either setting could not be read, or when there is no `agent-tls-mode` (a Rancher before it existed).
 */
export function fleetTlsBlocked(agentTlsMode, cacerts) {
  if (!cacerts || typeof cacerts !== 'object' || 'error' in cacerts) {
    return false;
  }

  return fleetTlsSetting(agentTlsMode).toLowerCase() === 'strict' && !fleetTlsSetting(cacerts);
}

/** The setting, and the value that lets Fleet's agents trust a publicly signed certificate. */
export const FLEET_TLS_SETTING = 'agent-tls-mode';
export const FLEET_TLS_SYSTEM_STORE = 'system-store';

/** Rancher's own page for the setting, opened to edit it (Global Settings, the setting's row). */
export const FLEET_TLS_SETTING_PAGE = '/dashboard/c/_/settings/management.cattle.io.setting/agent-tls-mode?mode=edit';

/**
 * What to do about it, in Rancher's own words for the setting: the setup card offers Set it for me, which makes the
 * change as the administrator, and the setting's own page (C4; it used to send the person to find it themselves).
 */
export const FLEET_TLS_FIX = 'Press Set it for me to set agent-tls-mode to System Store, or set it yourself in Rancher\'s Global Settings and press Check again.';
