// Since multi-user P3.4 (designs/multi-user/phase3-plan.md 2.5) dev-api says which pod a person's conversations, their
// agents-api and their home are in before it does anything with one. The rigs that run server.mjs's functions out of
// its source (refactor-stepA*, multiuser-p2-*) need that routing too. This is it, as it ships: the functions themselves,
// out of server.mjs, over a fake person and fake agents-api clients, so a rig takes the adopted pod's path through the
// same code a request takes, and a rig with a person of their own reaches theirs. Not a test file itself.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { agentsListingEmpty, agentsListingKey, agentsListingMerge } from '../dev-api/agents-listing.mjs';
import { personPodNamespace } from '../dev-api/person-pod.mjs';
import { PERSON_RECORD_AGENT_POD, PERSON_RECORD_MOUNTS } from '../dev-api/person-record.mjs';
import { personIdNamespace, personIdOf } from '../person-id.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs'), 'utf8');

/** One of server.mjs's top-level functions, as it ships. */
function serverPodsFunction(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  if (start < 0 || end < start) {
    throw new Error(`server.mjs has no function ${ name }`);
  }

  return server.slice(start, end + 2);
}

/** One top-level statement of server.mjs, from the line `prefix` starts to the first line that closes it. */
function serverPodsStatement(prefix) {
  const start = server.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));
  const end = server.indexOf(';\n', start);

  if (start < 0 || end < start) {
    throw new Error(`server.mjs has no ${ prefix }`);
  }

  return server.slice(start, end + 1);
}

/**
 * Which pod: a person's agent namespace, their agents-api, the code running now's, a listing's pod, a pod's root; and a
 * stream open to a person's own pod, counted so their pod is not stopped under it.
 */
export const SERVER_PODS_ROUTING = ['agentPodNamespaceOf', 'agentsApiFor', 'agentsApiHere', 'agentsApiOf', 'agentsApiUpgrade', 'listingPodOf', 'agentRootOf', 'agentRootFor', 'personPodStream'];
/** The per-person listing beside the adopted pod's: read each running pod's list, and merge them for the fold. */
export const SERVER_PODS_LISTING = ['personPodListings', 'listingPods', 'listingUnheard', 'personPodDown'];

/**
 * The routing, `{ code, stubs, asked, act, streams }`, for a rig to add to its own code and stubs.
 * - `client`: the adopted pod's agents-api (`agentsApiClient`).
 * - `own`: each person's own pod's agents-api, by owner; `agentsApiOwn.of` logs each ask in `asked`.
 * - `person`: whom the code running now acts for (`partsPerson`, a request's `devPerson`): null, the default, for the
 *   adopted pod's loop or a caller whose conversations are in the adopted pod. `act(person)` changes it.
 * - `streams`: the terminals and chats open to each person's own pod, by user id, as personPodStream counts them.
 */
export function serverPods({ client, own = {}, person = null } = {}) {
  const acting = { person };
  const asked = [];
  const streams = new Map();

  return {
    code:  SERVER_PODS_ROUTING.map(serverPodsFunction).join('\n'),
    asked,
    streams,
    act:   (next) => {
      acting.person = next;
    },
    stubs: {
      agentsApiClient: client,
      agentsApiOwn:    {
        of: (owner, namespace) => {
          asked.push({ owner, namespace });
          if (!own[owner]) {
            throw new Error(`the rig has no agents-api for ${ owner }`);
          }

          return own[owner];
        },
      },
      partsPerson:     () => acting.person,
      personOf:        async(req) => (req && 'devPerson' in req ? req.devPerson : acting.person),
      // A socket looks at its person's pod first if dev-api has not yet (N=45): these pods are the rig's, always up.
      personPodKnown:  async() => {},
      // A request's person; one that names none here is the adopted pod's.
      partsPersonOf:   async(req) => {
        req.devPerson ||= acting.person || { owner: 'local---u-adopted', userId: 'u-adopted', agentPod: PERSON_RECORD_AGENT_POD };
      },
      // The adopted person is an administrator here: who else may reach that pod is original-agent-gate.test.mjs's.
      agentGate:       { ask: async() => true, check: () => {}, enter: async() => {}, original: agentPlacesAdopted },
      agentGateHold:   () => {},
      personPodStreams: streams,
      personPodNamespace,
      agentPlacesAdopted,
      personIdOf,
      PERSON_RECORD_MOUNTS,
      AGENT_ROOT:      '/agent-workspace',
    },
  };
}

/**
 * The per-person listing, `{ code, stubs }`, for a listing rig beside serverPods' routing: the shipped functions over
 * `people` (records, each `{ owner, userId, ... }`) and whether each person's pod runs (`running`, by namespace). With no
 * people it reads the adopted pod alone, as a Rancher with nobody's own pod does.
 */
export function serverPodsListing({ people = [], running = new Map() } = {}) {
  return {
    code:  [serverPodsStatement('const agentsHeldPods ='), ...SERVER_PODS_LISTING.map(serverPodsFunction)].join('\n'),
    stubs: {
      people: {
        people:  async() => people,
        byOwner: async(owner) => people.find((p) => p.owner === owner) || null,
      },
      personPodRunning: running,
      agentsListingEmpty,
      agentsListingKey,
      agentsListingMerge,
      personIdNamespace,
    },
  };
}

/** A top-level statement of server.mjs that spans lines, such as `const listingWants = {...};`, for a rig's code. */
export function serverPodsBlock(prefix) {
  return serverPodsStatement(prefix);
}
