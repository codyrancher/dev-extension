// Who every new Rancher instance makes an administrator: the person who creates it, everyone in a
// list, and every member of the GitHub organizations the cluster's settings name.
//
// The creator is whoever is signed in to this Rancher with GitHub when the instance is made (their
// own `github_user://` principal); nobody is built in. The list is a ConfigMap on this Rancher,
// dev-system/dev-instance-admins, so it is changed by editing that rather than by releasing this
// extension: one key per GitHub login, whose value is that account's numeric id
// (https://api.github.com/users/<login> says what it is). The id is what Rancher's principal is made
// of; the login is only there so a person can read the list. The organizations are the
// `instanceAdminOrgs` setting (dev-settings.mjs), empty unless somebody sets it.
//
// createRancherInstance reads all three at create time, the way it reads the cloud credentials, so
// an instance keeps the admins it was made with.

export const INSTANCE_ADMINS_CONFIGMAP = 'dev-instance-admins';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes) {
  let out = '';
  let bits = 0;
  let value = 0;

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  return bits > 0 ? out + BASE32[(value << (5 - bits)) & 31] : out;
}

/**
 * The name Rancher gives the user a GitHub login creates: `u-` + base32(sha256(principal))[:10],
 * lowercased. Writing the User under that name is what makes the first login find it rather than
 * make a second one.
 */
export async function rancherUserName(githubId) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`github_user://${ githubId }`));

  return `u-${ base32(new Uint8Array(digest)).slice(0, 10).toLowerCase() }`;
}

/**
 * The rancher-single App's `adminPrincipals` and `adminUsers` values, indented for where
 * 70-admins.yaml puts them: an allow-list entry, a User and an admin GlobalRoleBinding for the
 * creator (`creator`, `{ login, id }`, first) and for each account in the ConfigMap's data, and an
 * allow-list entry and a GlobalRoleBinding for each organization id in `orgs`. `except` is ids
 * already covered. An entry whose login or id is not one GitHub could have is skipped. Nothing to
 * add is `{}`, which leaves the App's defaults in place: nobody but the bootstrap admin.
 *
 * @param {Record<string, string> | undefined} data
 * @param {string[]} [except]
 * @param {{ creator?: { login: string, id: string } | null, orgs?: string[] }} [who]
 */
export async function instanceAdminValues(data, except = [], { creator = null, orgs = [] } = {}) {
  const seen = new Set(except.map(String));
  const admins = [];
  const accounts = [...(creator?.login && creator?.id ? [[creator.login, creator.id]] : []), ...Object.entries(data || {})];
  const groups = [...new Set(orgs.map(String))].filter((id) => /^\d{1,12}$/.test(id));

  for (const [login, value] of accounts) {
    const id = String(value).trim();

    if (!/^[A-Za-z0-9-]{1,39}$/.test(login) || !/^\d+$/.test(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    admins.push({ login, id, user: await rancherUserName(id) });
  }

  if (!admins.length && !groups.length) {
    return {};
  }

  return {
    adminPrincipals: [
      ...admins.map(({ login, id }) => `      - github_user://${ id } # ${ login }`),
      ...groups.map((id) => `      - github_org://${ id }`),
    ].join('\n'),
    adminUsers: [...admins.map(({ login, id, user }) => [
      '    ---',
      '    apiVersion: management.cattle.io/v3',
      '    kind: User',
      '    metadata:',
      `      name: ${ user }`,
      `    displayName: ${ login }`,
      '    principalIds:',
      `      - github_user://${ id }`,
      `      - local://${ user }`,
      '    ---',
      '    apiVersion: management.cattle.io/v3',
      '    kind: GlobalRoleBinding',
      '    metadata:',
      `      name: grb-admin-${ user }`,
      '    globalRoleName: admin',
      `    userName: ${ user }`,
    ].join('\n')),
    // Every member of the organization, by its group principal: the org is on the allow-list above so
    // members can log in, and this binds the group to the admin global role.
    ...groups.map((id) => [
      '    ---',
      '    apiVersion: management.cattle.io/v3',
      '    kind: GlobalRoleBinding',
      '    metadata:',
      `      name: grb-admin-org-${ id }`,
      '    globalRoleName: admin',
      `    groupPrincipalName: github_org://${ id }`,
    ].join('\n'))].join('\n'),
  };
}
