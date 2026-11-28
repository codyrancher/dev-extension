/**
 * A provisioned Rancher's admin password, from the page (instance-password.mjs has the rules): read from the
 * instance's own Secret `rancher-admin` through this Rancher's proxy to the instance's cluster, copied and never
 * drawn; and "Set a new password" for an instance made before passwords were its own, which runs one script in the
 * instance's Rancher pod (the new password on stdin, the pod's own machine account to set it) and keeps the password
 * only once that Rancher took it. Every write here follows a press; nothing runs by itself on an existing instance.
 */
import { devFetch, clusterBase } from './api';
import {
  INSTANCE_PASSWORD_SECRET, INSTANCE_PASSWORD_NAMESPACE, INSTANCE_PASSWORD_KEY, INSTANCE_PASSWORD_CONTAINER,
  instancePasswordOf, instancePasswordScript, instanceSetNewPassword,
} from './instance-password.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const randomBytes = (n: number) => (globalThis.crypto || window.crypto).getRandomValues(new Uint8Array(n));
const secretPath = (clusterId: string) => `${ clusterBase(clusterId) }/api/v1/namespaces/${ INSTANCE_PASSWORD_NAMESPACE }/secrets/${ INSTANCE_PASSWORD_SECRET }`;

/** The instance's Secret: the object, null when it has none (404), undefined when its cluster could not be asked. */
export async function readInstanceSecret(clusterId: string): Promise<Json> {
  if (!clusterId) {
    return undefined;
  }
  try {
    return await devFetch(secretPath(clusterId), { timeoutMs: 10_000 });
  } catch (e: Json) {
    return Number(e?.status) === 404 ? null : undefined;
  }
}

/** Put the instance's admin password on the clipboard. Throws when there is none to copy. */
export async function copyInstancePassword(clusterId: string): Promise<void> {
  const password = instancePasswordOf(await readInstanceSecret(clusterId));

  if (!password) {
    throw new Error('This Rancher has no password of its own yet.');
  }
  await navigator.clipboard.writeText(password);
}

/** The instance's Rancher pod that is running, by the label its Deployment gives it. */
async function instancePod(name: string, clusterId: string): Promise<string> {
  const list = await devFetch(`${ clusterBase(clusterId) }/api/v1/namespaces/${ INSTANCE_PASSWORD_NAMESPACE }/pods?labelSelector=${ encodeURIComponent(`app=${ name }-rancher`) }`, { timeoutMs: 10_000 });
  const pod = (list?.items || []).find((p: Json) => p?.status?.phase === 'Running');

  if (!pod) {
    throw new Error('its Rancher pod is not running');
  }

  return pod.metadata.name;
}

/**
 * Run the script in the instance's Rancher pod through this Rancher's proxy, `stdin` written to it, and answer what
 * it printed. A WebSocket exec, as Rancher's own shells are: base64 channels, 0 in, 1 out, 2 err, 3 the status.
 */
async function runInInstance(name: string, clusterId: string, stdin: string): Promise<string> {
  const pod = await instancePod(name, clusterId);
  const query = ['container', INSTANCE_PASSWORD_CONTAINER, 'stdin', 'true', 'stdout', 'true', 'stderr', 'true', 'tty', 'false'];
  const params = [];

  for (let i = 0; i < query.length; i += 2) {
    params.push(`${ query[i] }=${ query[i + 1] }`);
  }
  for (const word of ['sh', '-c', instancePasswordScript()]) {
    params.push(`command=${ encodeURIComponent(word) }`);
  }
  const url = `${ window.location.protocol === 'https:' ? 'wss' : 'ws' }://${ window.location.host }${ clusterBase(clusterId) }/api/v1/namespaces/${ INSTANCE_PASSWORD_NAMESPACE }/pods/${ pod }/exec?${ params.join('&') }`;

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, 'base64.channel.k8s.io');
    let out = '';
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('it did not answer within 45 seconds'));
    }, 45_000);

    socket.onopen = () => socket.send(`0${ btoa(`${ stdin }\n`) }`);
    socket.onmessage = (event) => {
      const data = String(event.data || '');

      if (data[0] === '1') {
        out += atob(data.slice(1));
      }
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error('its Rancher pod could not be reached'));
    };
    socket.onclose = () => {
      clearTimeout(timer);
      resolve(out);
    };
  });
}

/**
 * Keep a password Rancher took: first in the Installation's values (`adminPassword`), which the instance's bundle
 * renders into `rancher-admin`, so no later render puts an old value back; then in the Secret itself, so Copy has it
 * before the bundle lands.
 */
async function keepInstancePassword(name: string, clusterId: string, password: string): Promise<void> {
  await devFetch(`${ clusterBase('local') }/apis/appsplus.io/v1alpha1/appinstances/${ encodeURIComponent(name) }`, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({ spec: { values: { adminPassword: password } } }),
  });
  const body = { stringData: { [INSTANCE_PASSWORD_KEY]: password } };

  try {
    await devFetch(secretPath(clusterId), { method: 'PATCH', headers: { 'Content-Type': 'application/merge-patch+json' }, body: JSON.stringify(body) });
  } catch (e: Json) {
    if (Number(e?.status) !== 404) {
      return; // The bundle writes it from the values just set.
    }
    await devFetch(`${ clusterBase(clusterId) }/api/v1/namespaces/${ INSTANCE_PASSWORD_NAMESPACE }/secrets`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { name: INSTANCE_PASSWORD_SECRET, namespace: INSTANCE_PASSWORD_NAMESPACE }, ...body,
      }),
    }).catch(() => undefined);
  }
}

/** "Set a new password" on an instance, on the person's press: `{ ok, message }` (instance-password.mjs). */
export function setNewInstancePassword(name: string, clusterId: string): Promise<{ ok: boolean; message: string }> {
  return instanceSetNewPassword({
    name,
    randomBytes,
    run:  (password: string) => runInInstance(name, clusterId, password),
    keep: (password: string) => keepInstancePassword(name, clusterId, password),
  });
}

/** A new instance's values with its own admin password (ranchers.ts, createRancherInstance). */
export { instancePasswordValues } from './instance-password.mjs';
export const newInstanceRandomBytes = randomBytes;
