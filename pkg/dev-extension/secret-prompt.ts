// On-demand credential asks, by the service name a page, a tool or a conversation knows: since onboarding P3
// each is the one ask (connect.ts), so a token is asked for the same way, and checked before it is saved,
// wherever it is first needed.
import { ask, requireAuthor, ConnectId } from './connect';

/** The services an ask exists for, by the names callers use, and the connection each opens. */
export const SECRET_SERVICES: Record<string, { id: ConnectId }> = {
  github:          { id: 'github' },
  jira:            { id: 'jira' },
  confluence:      { id: 'confluence' },
  figma:           { id: 'figma' },
  vpn:             { id: 'vpn' },
  rancher:         { id: 'registry' },
  registry:        { id: 'registry' },
  aws:             { id: 'aws' },
  'rancher-oauth': { id: 'rancher-oauth' },
  'cert-email':    { id: 'cert-email' },
  // A fix an agent started with no commit author yet (dev-api's ask): saved from the GitHub account, nothing asked.
  author:          { id: 'author' },
};

/**
 * Open the ask for `serviceId`, saying `reason` (what was being attempted) where the sheet has something to set up
 * first; true once it is saved, false for Not now or a service with no ask. The commit author is not asked for.
 */
export function promptForSecret(serviceId: string, reason = ''): Promise<boolean> {
  const service = SECRET_SERVICES[serviceId];

  if (service?.id === 'author') {
    return requireAuthor('');
  }

  return service ? ask(service.id, reason ? { why: reason } : {}) : Promise.resolve(false);
}
