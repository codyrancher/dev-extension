// What the machine was doing, a line every 15 seconds on its own disk: when Rancher went on 28 December 2026 with
// seventeen chats started in two minutes, nothing had kept whether the processor, the memory or the disk ran out first.
//
// `.node-log/<day>.jsonl` beside the workspaces, a week of it and under 60 MB. It is written by every dev-api, not by
// the holder of the Lease alone, since a Kubernetes that stops answering takes the Lease with it. Ids and numbers only:
// no title, no text and no name of anybody, nor of a namespace that somebody could have named.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `capacity` or `CAPACITY_`.
import { capacityProc } from './capacity.mjs';

/** How often a line is written. */
export const CAPACITY_RECORD_MS = 15_000;
const CAPACITY_RECORD_DAYS = 7;
const CAPACITY_RECORD_BYTES = 8 * 1024 ** 2;
/** Lines kept while the disk takes none: half an hour. */
const CAPACITY_RECORD_KEPT = 120;
/** Pods named one by one, the largest. */
const CAPACITY_RECORD_PODS = 5;
const CAPACITY_RECORD_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
/** Namespaces with a name of Rancher's, Kubernetes' or Workbench's own giving. */
const CAPACITY_RECORD_KNOWN = /^(cattle-[a-z-]+|kube-[a-z-]+|cert-manager|dev-system|dev-agents)$/;
const CAPACITY_MIB = 1024 ** 2;

/** The machine's counters, from the /proc of a container on it; null for each that is not there. */
export function capacityCounters(readFile) {
  const text = (file) => {
    try {
      return String(readFile(file));
    } catch {
      return '';
    }
  };
  const one = (from, pattern) => {
    const m = pattern.exec(from);

    return m ? Number(m[1]) : null;
  };
  const [cpu, io, memory] = ['cpu', 'io', 'memory'].map((what) => text(`/proc/pressure/${ what }`));
  const [meminfo, vmstat, loadavg] = ['meminfo', 'vmstat', 'loadavg'].map((what) => text(`/proc/${ what }`));
  const some = (from) => one(from, /^some .*total=(\d+)/m);
  const all = (from) => one(from, /^full .*total=(\d+)/m);
  const swapTotal = one(meminfo, /^SwapTotal:\s+(\d+)/m);

  return {
    ticks:   capacityProc({ stat: text('/proc/stat'), meminfo })?.ticks ?? null,
    wait:    { cpu: some(cpu), io: some(io), ioAll: all(io), mem: some(memory), memAll: all(memory) },
    free:    one(meminfo, /^MemAvailable:\s+(\d+)/m),
    swap:    swapTotal === null ? null : swapTotal - (one(meminfo, /^SwapFree:\s+(\d+)/m) || 0),
    swapped: vmstat ? (one(vmstat, /^pswpin (\d+)/m) || 0) + (one(vmstat, /^pswpout (\d+)/m) || 0) : null,
    oom:     one(vmstat, /^oom_kill (\d+)/m),
    run:     one(loadavg, /^\S+ \S+ \S+ (\d+)\//),
    tasks:   one(loadavg, /^\S+ \S+ \S+ \d+\/(\d+)/),
  };
}

/**
 * One line of the log.
 *
 *   t, late, by   when, how many ms later than it was due (this process had no turn), and which dev-api wrote it
 *   cpu, of       cores in use since the line before, of how many
 *   run, tasks    threads that want a core now, and all there are
 *   wait          % of the time since the line before that something waited (`All`: that everything did), for the
 *                 processor, the disk and memory
 *   free, swap    MiB available, and MiB swapped out; swapped, oom: pages moved and processes killed since the line before
 *   api, kubelet, list   ms that Kubernetes, the kubelet and agents-api's list took to answer last
 *   age           seconds since the machine was last read, which says how old what follows is
 *   k3s, pods, chats     [cores, MiB, % of the time it waited for a core]: Kubernetes itself, every pod together, and the
 *                 pod the chats run in. What `cpu` has over k3s and pods together is Rancher and the rest of the host.
 *   top           the same for the largest pods, each by its namespace, when that is not somebody's, and its uid
 *   level, why, coming, line, held       the guard: its level, what is short, cores still to come, how many wait, and how
 *                 many workspaces are held under their limit
 *   up, busy, begun      agents running, those in a turn, and those that started since the line before
 */
export function capacityRecord({
  at, late = 0, by = '', counters, before = null, guard = {}, reading = null, list = null, agents = [], begun = 0,
}) {
  const span = before ? at - before.at : 0;
  const since = (now, was) => (span > 0 && now !== null && was !== null && was !== undefined && now >= was ? now - was : null);
  const tenth = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);
  const part = (use) => (use ? [tenth(use.cores), Math.round((use.memory || 0) / CAPACITY_MIB), Math.round(use.wait || 0)] : null);
  const ticks = since(counters.ticks, before?.counters.ticks);
  const node = reading?.nodes[0] || null;
  const pods = [...(reading?.pods.values() || [])];
  const largest = [...pods].sort((a, b) => b.cores - a.cores).slice(0, CAPACITY_RECORD_PODS);

  return {
    t:       new Date(at).toISOString(),
    late:    Math.round(late),
    by,
    cpu:     ticks === null ? null : tenth(ticks / 100 / (span / 1000)),
    of:      node?.cores || null,
    run:     counters.run,
    tasks:   counters.tasks,
    wait:    Object.fromEntries(Object.entries(counters.wait).map(([what, total]) => {
      const waited = since(total, before?.counters.wait[what]);

      return [what, waited === null ? null : Math.min(100, Math.round(waited / 10 / span))];
    })),
    free:    counters.free === null ? null : Math.round(counters.free / 1024),
    swap:    counters.swap === null ? null : Math.round(counters.swap / 1024),
    swapped: since(counters.swapped, before?.counters.swapped),
    oom:     since(counters.oom, before?.counters.oom),
    api:     guard.api ?? null,
    kubelet: guard.kubelet ?? null,
    list:    list?.ms ?? null,
    age:     reading ? Math.round((at - reading.at) / 1000) : null,
    k3s:     part(node?.k3s),
    pods:    node?.podsUse ? [...part(node.podsUse), pods.length] : null,
    chats:   part(pods.find((pod) => pod.namespace === 'dev-agents' && /^agent-/.test(pod.name))),
    top:     largest.map((pod) => [`${ CAPACITY_RECORD_KNOWN.test(pod.namespace) ? `${ pod.namespace }/` : '' }${ String(pod.uid || '').slice(0, 8) }`, ...part(pod)]),
    level:   guard.level || '',
    why:     guard.reason || '',
    coming:  tenth(guard.coming || 0),
    line:    guard.waiting || 0,
    held:    guard.slowed || 0,
    up:      agents.filter((row) => row?.alive).length,
    busy:    agents.filter((row) => row?.alive && row.state === 'working').length,
    begun,
  };
}

/**
 * Writes the log.
 *
 * The disk may be what is short, so nothing here waits for it: a line is handed over whenever the one before it is down,
 * with those that came meanwhile. A log that cannot be written is said once, and is nobody's trouble.
 *
 * @param dir    The directory it is in, made when it is not there.
 * @param fs     `mkdir`, `readdir`, `stat`, `unlink` and `appendFile`, as node:fs/promises has them.
 * @param sample `() => ` what capacityRecord needs beside the counters: `{ guard, reading, list, agents, begun }`.
 * @returns `{ record() }`, which the loop calls.
 */
export function capacityRecorderFor({
  dir, fs, readFile, sample, by = '', now = Date.now, log = () => {},
}) {
  let before = null;
  let kept = [];
  let writing = null;
  let day = '';
  let size = 0;
  let said = '';

  /** The day's file, how much it holds already, and the days that have had their week. */
  async function open(today) {
    await fs.mkdir(dir, { recursive: true });
    size = (await fs.stat(`${ dir }/${ today }.jsonl`).catch(() => null))?.size || 0;
    day = today;
    const days = (await fs.readdir(dir)).filter((name) => CAPACITY_RECORD_FILE.test(name) && name !== `${ today }.jsonl`).sort();

    for (const name of days.slice(0, Math.max(0, days.length - (CAPACITY_RECORD_DAYS - 1)))) {
      await fs.unlink(`${ dir }/${ name }`).catch(() => {});
    }
  }

  async function write() {
    while (kept.length) {
      const today = kept[0].day;
      const some = kept.filter((line) => line.day === today);
      const text = some.map((line) => line.text).join('');

      if (day !== today) {
        await open(today);
      }
      if (size + text.length <= CAPACITY_RECORD_BYTES) {
        await fs.appendFile(`${ dir }/${ today }.jsonl`, text);
        size += text.length;
      }
      kept = kept.filter((line) => !some.includes(line));
    }
  }

  /** Read the machine and note it: throws nothing, and answers when what there is has been written. */
  function record() {
    const at = now();

    try {
      const counters = capacityCounters(readFile);
      const line = capacityRecord({
        at, by, counters, before, late: before ? Math.max(0, at - before.at - CAPACITY_RECORD_MS) : 0, ...sample(),
      });

      before = { at, counters };
      kept = [...kept, { day: line.t.slice(0, 10), text: `${ JSON.stringify(line) }\n` }].slice(-CAPACITY_RECORD_KEPT);
    } catch (e) {
      failed(e);
    }
    writing = writing || write().then(() => {
      said = '';
    }, failed).finally(() => {
      writing = null;
    });

    return writing;
  }

  function failed(e) {
    const why = String(e?.code || e?.message || e);

    if (said !== why) {
      said = why;
      log(`what the machine does is not being kept: ${ why }`);
    }
  }

  return { record };
}
