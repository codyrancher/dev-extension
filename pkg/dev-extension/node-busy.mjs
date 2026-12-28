// How busy the node is, for the shell scripts that ask before they start something heavy, or before they call something
// slow dead. What is asked is how much of its processors' time was in use between two reads of /proc/stat, which is the
// node's in a container too. Never the load average: that also counts threads that use no processor, and read 32 on
// twelve processors of which three quarters were idle (2026-12-28).
//
// Inlined into dev-api's server.mjs by gen-dev-api.mjs, so every top-level name starts with `NODE_BUSY_`.

/** The percentage in use that makes a node busy: where the governor starts to take processors back (capacity.mjs). */
export const NODE_BUSY_PERCENT = 90;

/**
 * Three functions, for `sh` as well as bash, which run no other program than `sleep`:
 *   cpu_ticks           prints what the processors have done since the node started, in use and not;
 *   cpu_used <ticks>    prints the percentage in use since then. A disk being waited for is not a processor in use;
 *   cpu_busy            looks for two seconds, and is true from NODE_BUSY_PERCENT up. `$used` is what it saw.
 * What cannot be read is 0 percent, so that nothing waits, or is spared, for a reason nobody knows.
 */
export const NODE_BUSY_SH = [
  'cpu_ticks() { read -r x u n s i w q f t x < /proc/stat && echo $((u + n + s + q + f + t)) $((i + w)); }',
  'cpu_used() { set -- $1 $(cpu_ticks); [ $# -eq 4 ] && [ $(($3 + $4)) -gt $(($1 + $2)) ] && echo $((100 * ($3 - $1) / ($3 + $4 - $1 - $2))) || echo 0; }',
  `cpu_busy() { used=$(cpu_ticks); sleep 2; used=$(cpu_used "$used"); [ "$used" -ge ${ NODE_BUSY_PERCENT } ]; }`,
].join('\n');
