// A provisioned Rancher's admin password (P2's design section 3, carried from P1): made for each new instance when
// it is created, never one shared literal, and kept in the instance's own Secret `rancher-admin` (cattle-system, on
// the instance's cluster, rendered by its bundle from the Installation's `adminPassword`). The page copies it, never
// draws it. An instance made before this has no such password: "Set a new password" makes one, sets it on the
// instance through its own machine account, checks that it signs in, and only then keeps it; nothing changes unless
// the person presses, and a failure leaves the old password working.
//
// Pure, for the node tests: the page's side (instance-password.ts) reads, writes and runs the script through Rancher.
import { toolPasswordNew, TOOL_PASSWORD_LENGTH } from './tool-password.mjs';

/** The Secret on the instance's own cluster, its namespace and its key: the same names as a Rancher tool's. */
export const INSTANCE_PASSWORD_SECRET = 'rancher-admin';
export const INSTANCE_PASSWORD_NAMESPACE = 'cattle-system';
export const INSTANCE_PASSWORD_KEY = 'password';
export const INSTANCE_PASSWORD_LENGTH = TOOL_PASSWORD_LENGTH;

/** The container of the instance's Rancher pod that the script runs in: it has curl, kubectl and the machine account. */
export const INSTANCE_PASSWORD_CONTAINER = 'bootstrap-auth';

/** A new instance's values with its own password, from `randomBytes(n)`. */
export function instancePasswordValues(values, randomBytes) {
  return { ...values, adminPassword: toolPasswordNew(randomBytes) };
}

/** The password a `rancher-admin` Secret holds, '' when it holds none (an instance made before passwords were its own). */
export function instancePasswordOf(secret) {
  const plain = secret?.stringData?.[INSTANCE_PASSWORD_KEY];

  if (plain) {
    return String(plain);
  }
  const encoded = secret?.data?.[INSTANCE_PASSWORD_KEY];

  try {
    return encoded ? (typeof atob === 'function' ? atob(String(encoded)) : Buffer.from(String(encoded), 'base64').toString('utf8')) : '';
  } catch {
    return '';
  }
}

/**
 * Where an instance stands: `unknown` until its Secret could be asked for (not up, or not reachable), `own` when it
 * holds a password of its own, `shared` when it holds none, which is every instance made before this change.
 */
export function instancePasswordState(secret) {
  if (secret === undefined) {
    return 'unknown';
  }

  return instancePasswordOf(secret) ? 'own' : 'shared';
}

/**
 * The script "Set a new password" runs in the instance's Rancher pod. The new password arrives on stdin, never in the
 * command (which the apiserver logs); the machine account's token is read from the pod's own mount and never leaves
 * it. It sets the local admin's password through Rancher's own API, then signs in with it to prove it, and prints one
 * line per step: `result=no-agent|no-admin`, `set=<status>`, `login=<status>`.
 */
export function instancePasswordScript() {
  return [
    'read -r p',
    't=$(sed -n \'s/^    token: //p\' /bootstrap/agent.yaml 2>/dev/null | tail -1)',
    '[ -n "$t" ] || { echo result=no-agent; exit 0; }',
    'id=$(kubectl get users.management.cattle.io -o jsonpath=\'{range .items[?(@.username=="admin")]}{.metadata.name}{"\\n"}{end}\' 2>/dev/null | head -1)',
    '[ -n "$id" ] || { echo result=no-admin; exit 0; }',
    'code=$({ printf \'header = "Authorization: Bearer dev-agent:%s"\\n\' "$t"; printf \'data = "{\\\\"newPassword\\\\":\\\\"%s\\\\"}"\\n\' "$p"; } | curl -sk --config - -o /dev/null -w \'%{http_code}\' -H \'Content-Type: application/json\' -X POST "https://localhost/v3/users/$id?action=setpassword")',
    'echo "set=$code"',
    'case "$code" in 200|201) ;; *) exit 0 ;; esac',
    'login=$(printf \'data = "{\\\\"username\\\\":\\\\"admin\\\\",\\\\"password\\\\":\\\\"%s\\\\",\\\\"ttl\\\\":60000,\\\\"responseType\\\\":\\\\"json\\\\"}"\\n\' "$p" | curl -sk --config - -o /dev/null -w \'%{http_code}\' -H \'Content-Type: application/json\' -X POST "https://localhost/v3-public/localProviders/local?action=login")',
    'echo "login=$login"',
  ].join('\n');
}

/** What the script said: `{ changed, signedIn, why }`. `changed` is the instance's password having moved. */
export function instancePasswordResult(output) {
  const text = String(output || '');
  const said = (key) => (new RegExp(`^${ key }=(\\S*)`, 'm').exec(text) || [])[1] || '';
  const result = said('result');
  const set = said('set');
  const login = said('login');
  const changed = ['200', '201'].includes(set);

  if (result === 'no-agent') {
    return { changed: false, signedIn: false, why: 'it has no machine account for Dev to use' };
  }
  if (result === 'no-admin') {
    return { changed: false, signedIn: false, why: 'it has no local admin user' };
  }
  if (!changed) {
    return { changed: false, signedIn: false, why: set ? `Rancher answered ${ set }` : 'Rancher did not answer' };
  }

  return { changed: true, signedIn: ['200', '201'].includes(login), why: '' };
}

/** The line under a Rancher, by where it stands (P2's design section 3). */
export const INSTANCE_PASSWORD_LINES = {
  first:  'Sign in as admin. The password is this Rancher\'s own; copy it from the menu.',
  shared: 'This Rancher still uses a shared default password.',
};

/** A failed "Set a new password": what happened, and that the old one still works. */
export function instancePasswordFailure(name, message) {
  return `Dev couldn't change the password on ${ name }: ${ message }. Sign in to it and change it there.`;
}

/**
 * "Set a new password", in the order that keeps the old one working on any failure: make one, set it on the instance
 * (`run` the script with it on stdin), and only once Rancher took it keep it where Dev reads it (`keep`). Answers
 * `{ ok, message }`; `ok` false changed nothing that Dev keeps, and the instance's password is unchanged unless
 * Rancher said it took the new one.
 */
export async function instanceSetNewPassword({
  name, randomBytes, run, keep,
}) {
  const password = toolPasswordNew(randomBytes);
  let output = '';

  try {
    output = await run(password);
  } catch (e) {
    return { ok: false, message: instancePasswordFailure(name, String(e?.message || e)) };
  }
  const result = instancePasswordResult(output);

  if (!result.changed) {
    return { ok: false, message: instancePasswordFailure(name, result.why) };
  }
  // Rancher took it: from here the old one no longer works, so it is kept even when the sign-in check did not answer.
  try {
    await keep(password);
  } catch (e) {
    return { ok: false, kept: false, message: `${ name } has a new admin password, but Dev couldn't keep it: ${ String(e?.message || e) }. Press Set a new password again; it does not need the old one.` };
  }

  return { ok: true, message: result.signedIn ? '' : `${ name } has a new admin password; Dev couldn't sign in with it to check.` };
}
