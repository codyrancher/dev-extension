// Preloaded (`node --import`) into an agents-api a test spawns, by DIE_WITH_PARENT in die-with-parent.mjs.
//
// A test that is killed, or timed out by the runner, never reaches its after(), so the agents-api it started is
// reparented and goes on serving a deleted tree, holding a port and its fake CLIs for as long as the pod lives (four
// for 27 hours in lte-live's pod, 2026-12-19). The parent's going is seen as the pid this process was given to
// changing, and the service is then ended the way the kubelet ends one, so it closes its own chats and terminals.
const parent = process.ppid;
const watch = setInterval(() => {
  if (process.ppid === parent) {
    return;
  }
  clearInterval(watch);
  process.kill(process.pid, 'SIGTERM');
  // Its own SIGTERM path ends it within five seconds; this is for one that cannot get there.
  setTimeout(() => process.exit(1), 8_000).unref();
}, 250);

watch.unref();
