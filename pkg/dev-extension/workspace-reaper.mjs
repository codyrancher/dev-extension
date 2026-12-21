// The last process of the pods Workbench makes only to be exec-ed into: the workspace's container (lte.ts, both boots)
// and a collaborator's exec pod (dev-api/collab-exec.mjs). Plain module with no imports, so the page renders it into the
// workspace template and dev-api inlines it; its names start with WORKSPACE_REAPER for dev-api's one scope.

/**
 * What PID 1 runs once the boot is done: reap, and wait for the kubelet.
 *
 * A command exec-ed into the pod is not PID 1's child, but any process it leaves running when its own parent exits is
 * handed to PID 1, which has to wait for it when it ends or it stays a zombie, holding one of the node's pids until the
 * pod goes, and every pod on the node draws from the one task limit. `sleep infinity` waited for none: lte-live's pod
 * held 15,526 zombies on 2026-12-21. A process that ignores SIGCHLD has the kernel reap its children as they end, and an
 * orphan that is already dead when it is handed over, so nothing here calls wait(). The agent pod's PID 1 does the same
 * (seed/agent/boot.sh).
 *
 * SIGTERM and SIGINT are blocked and taken with sigwaitinfo, and end it only when they come from outside the pod's PID
 * namespace, which the kernel reports as sender pid 0: the kubelet stopping the container, which no longer sits out the
 * grace period as it did with sleep. One sent from inside, a command's `pkill` that happens to match, is passed over, as
 * PID 1 has always passed over a signal it had no handler for.
 */
const WORKSPACE_REAPER_PY = [
  'import signal',
  'signal.signal(signal.SIGCHLD, signal.SIG_IGN)',
  'stop = {signal.SIGTERM, signal.SIGINT}',
  'signal.pthread_sigmask(signal.SIG_BLOCK, stop)',
  'while signal.sigwaitinfo(stop).si_pid:',
  '    pass',
].join('\n');

/**
 * The boot's last command, which replaces its shell with the reaper as PID 1. python3 is in the node:24 base and the
 * workspace image asserts it (workspace-image.mjs, WORKSPACE_IMAGE_ASSERTED). `-I` keeps PID 1's working directory, the
 * checkout, and any PYTHON* variable out of what it imports. No quote, `$`, backtick or backslash anywhere in it: the
 * root boot runs it inside a single-quoted `sh -c`.
 */
export const WORKSPACE_REAPER = `exec python3 -I -c "${ WORKSPACE_REAPER_PY }"`;
