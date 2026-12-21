// Single source of truth for the conversation-ID route pattern in dev-api.
//
// Matches both the shared agent pod (`agent-1`, `agent_ws-2`) and per-person / harness pods
// (`p-<slug>-1`, `h-<slug>_<ws>-2`), and a machine workspace's chats (`m-<workspace>-1`; designs/machines/spec.md, X3).

export const CONV_ID_PATTERN = '(agent(?:_[a-z0-9-]+)?-\\d+|[phm]-[a-z0-9-]+(?:_[a-z0-9-]+)?-\\d+)';

/** Build a RegExp matching `/conversations/<id><suffix>` anchored at both ends. */
export function convRoute(suffix = '') {
  return new RegExp(`^/conversations/${ CONV_ID_PATTERN }${ suffix }$`);
}
