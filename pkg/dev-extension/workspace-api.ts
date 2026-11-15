// The in-cluster API's source is pkg/dev-extension/dev-api/server.mjs, a real file with a real
// syntax check; scripts/gen-dev-api.mjs packs it into the strings the ConfigMap needs.
import { DEV_API_LOADER, DEV_API_PAYLOAD } from './dev-api.generated';

/**
 * dev-api's source as its ConfigMap carries it, key by key.
 *
 * `server.mjs` is what the Deployment runs, and the Deployment is never rewritten once created, so the
 * name stays; since the source outgrew what one PUT through Rancher's proxy may carry, it holds only a
 * loader (dev-api/loader.mjs). The server is `server.mjs.gz.b64`, gzipped and base64'd at build time,
 * which the loader unpacks at start. The two travel in the same write, so a ConfigMap never holds one
 * without the other, and a ConfigMap an older release wrote with the whole server in `server.mjs` loses
 * that copy to the loader on the same write.
 */
export const WORKSPACE_API_FILES: Record<string, string> = {
  'server.mjs':        DEV_API_LOADER,
  'server.mjs.gz.b64': DEV_API_PAYLOAD,
};
