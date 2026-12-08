// Whose GitHub token answers the calls nobody can place: the My Work queue, automations, and the pages'
// own GitHub reads (DEV_SECRET_OWNER on dev-api, which passes it to external-services-api). With two
// people's tokens saved and nobody named, every such call is refused with a 409 and the queue stops for
// everyone (install-onboarding F38). Until each call is traced to its person (phase 2), an administrator
// names one.
//
// Set as the administrator, through the apiserver: a strategic merge of the one env var into dev-api's
// container, which rolls dev-api. The installers create that Deployment once and never rewrite its env
// (api.ts, `ensure` and reconcileApiMounts), so the choice survives upgrades.
import {
  devFetch, clusterBase, DEV_SYSTEM_NAMESPACE, DEV_API, K8S_METADATA_ONLY,
} from './api';

const DEV_API_DEPLOYMENT = `${ clusterBase('local') }/apis/apps/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/deployments/dev-api`;

/** Name `store` (a `dev-secrets-<owner>` Secret) as the one that answers calls nobody can place; '' takes the name away. */
export async function setSecretOwner(store: string): Promise<void> {
  if (store && !/^dev-secrets-[a-z0-9][a-z0-9.-]*$/.test(store)) {
    throw new Error(`${ store } is not a secret store's name.`);
  }
  const env = store ? [{ name: 'DEV_SECRET_OWNER', value: store }] : [{ name: 'DEV_SECRET_OWNER', $patch: 'delete' }];

  await devFetch(DEV_API_DEPLOYMENT, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/strategic-merge-patch+json' },
    body:    JSON.stringify({ spec: { template: { spec: { containers: [{ name: 'api', env }] } } } }),
  });
}

/**
 * Which stores hold a GitHub token and which one is named.
 *
 * Since multi-user P1.13 (spec S22) the page reads no one's Secret for it: dev-api answers
 * GET /system/secret-owner as the person, from the reads it already makes. A dev-api from before
 * that route (404, or 405) leaves the names alone: the stores' metadata, which carries no data, so
 * every store counts as one that may hold a token, and the named one from dev-api's Deployment.
 */
export async function readSecretOwnerState(): Promise<{ holders: string[]; owner: string }> {
  try {
    const state = await devFetch(`${ DEV_API }/system/secret-owner`);

    return { holders: [...(state?.holders || [])].map(String).sort(), owner: String(state?.owner || '') };
  } catch (e) {
    if (![404, 405].includes(Number((e as { status?: number })?.status))) {
      throw e;
    }
  }
  const base = clusterBase('local');
  const [stores, deployment] = await Promise.all([
    devFetch(`${ base }/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/secrets?labelSelector=dev.rancher.io%2Fkind%3Dsecrets`, { headers: { Accept: K8S_METADATA_ONLY } }),
    devFetch(`${ base }/v1/apps.deployments/${ DEV_SYSTEM_NAMESPACE }/dev-api`),
  ]);
  const env = deployment?.spec?.template?.spec?.containers?.find((c: { name?: string }) => c?.name === 'api')?.env || [];

  return {
    holders: (stores?.items || []).map((s: { metadata?: { name?: string } }) => String(s?.metadata?.name || '')).filter(Boolean).sort(),
    owner:   String(env.find((e: { name?: string }) => e?.name === 'DEV_SECRET_OWNER')?.value || ''),
  };
}
