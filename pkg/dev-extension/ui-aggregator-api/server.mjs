// ui-aggregator-api's process: its own Deployment in dev-system, run from its own source ConfigMap
// (scripts/gen-ui-aggregator-api.mjs packs this file and the modules beside it into one).
//
// Kept to this: an apiserver client with the pod's own account, the service (aggregator.mjs), a clock
// that ticks it, and a graceful stop. Since C2 the service also makes calls as its callers
// (impersonate.mjs, which builds its own requests); this hands it only where the apiserver is and how
// to read the pod's token. Every change here rolls the process, and a process that does not
// come up is an APIService that is not available, which stalls namespace deletion on the cluster; the
// rolling update keeps the old pod serving until the new one is Ready, and the less there is here the
// less there is to get wrong. Nothing of dev-api is needed to say who is calling.
//
// C3's seam: dev-api's interface will be an HTTP client built here (dev-api's Service, with a token
// this pod mints for it) and handed to uiAggregator beside `kube`. Not built in C1.
import fs from 'node:fs';
import { uiAggregator } from './aggregator.mjs';

const ROOT = 'https://kubernetes.default.svc';
const SA = '/var/run/secrets/kubernetes.io/serviceaccount';

/** The pod's token, read each time: the kubelet replaces the projected file before it expires. */
function token() {
  return fs.readFileSync(`${ SA }/token`, 'utf8').trim();
}

/**
 * One apiserver call with the pod's own token, answering the parsed body or throwing an Error with the
 * HTTP status. Its headers are its own whatever `init` says, so it never carries an Impersonate-*
 * header: acting as a caller is impersonate.mjs's alone.
 */
async function kube(path, init = {}) {
  const response = await fetch(`${ ROOT }${ path }`, {
    ...init,
    headers: {
      authorization:  `Bearer ${ token() }`,
      'content-type': init.method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
    },
  });
  const text = await response.text();
  let body = null;

  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw Object.assign(new Error(`${ response.status } from ${ path }${ body?.message ? `: ${ body.message }` : '' }`), { status: response.status });
  }
  if (!body) {
    throw new Error(`${ path } answered ${ response.status } with something that is not JSON`);
  }

  return body;
}

/** The release whose source this is, as the page wrote it beside the source. */
function release() {
  try {
    return fs.readFileSync('/seed/version', 'utf8').trim();
  } catch {
    return '';
  }
}

const service = uiAggregator({
  kube, apiserver: ROOT, token, port: Number(process.env.PORT || 8443), version: release(), log: (line) => console.log(`[ui-aggregator-api] ${ line }`),
});

/** Look now, then again when the service says: soon while it is not serving yet, else every ten minutes. */
async function clock() {
  await service.tick();
  setTimeout(clock, service.nextTickMs());
}

clock();

/*
 * A stop that does not drop the apiserver's requests. The pod leaves the Service's endpoints when it
 * is told to stop, but that reaches the apiserver a moment later, so for a few seconds requests still
 * arrive: this stops being Ready at once, keeps answering for five seconds, and only then exits.
 */
process.once('SIGTERM', () => {
  service.drain();
  setTimeout(() => process.exit(0), 5000);
});
