// Shared ref-counted reactive clock for relative-time displays and periodic UI ticks.
//
// Components and modules sharing the same interval bucket (e.g. 1000ms, 15000ms, 30000ms, 60000ms)
// share a single setInterval timer. When the last consumer for a bucket releases, the interval is
// cleared immediately. Calls setInterval / clearInterval directly (never as object properties) so
// Chrome never throws "Illegal invocation".
import { onBeforeUnmount, ref, watch } from 'vue';
import type { Ref } from 'vue';

interface ClockBucket {
  now: Ref<number>;
  count: number;
  timer: ReturnType<typeof setInterval> | null;
  listeners: Set<(now: number) => void>;
}

const buckets = new Map<number, ClockBucket>();

function normalizeInterval(intervalMs: number): number {
  const n = Math.floor(Number(intervalMs) || 0);

  return n > 0 ? n : 1000;
}

function retainBucket(intervalMs: number): ClockBucket {
  const ms = normalizeInterval(intervalMs);
  let bucket = buckets.get(ms);

  if (!bucket) {
    bucket = {
      now:       ref(Date.now()),
      count:     0,
      timer:     null,
      listeners: new Set(),
    };
    buckets.set(ms, bucket);
  }

  bucket.count += 1;

  if (bucket.count === 1) {
    bucket.now.value = Date.now();
    const target = bucket;

    target.timer = setInterval(() => {
      const t = Date.now();

      target.now.value = t;
      for (const fn of target.listeners) {
        fn(t);
      }
    }, ms);
  }

  return bucket;
}

function releaseBucket(intervalMs: number, bucket: ClockBucket): void {
  bucket.count = Math.max(0, bucket.count - 1);

  if (bucket.count === 0) {
    if (bucket.timer !== null) {
      clearInterval(bucket.timer);
      bucket.timer = null;
    }
    const ms = normalizeInterval(intervalMs);

    if (buckets.get(ms) === bucket) {
      buckets.delete(ms);
    }
  }
}

/**
 * Acquire a shared reactive `now` ref ticking every `intervalMs`.
 * Call `release()` when done (idempotent).
 */
export function acquireNow(intervalMs = 1000): { now: Ref<number>; release: () => void } {
  const ms = normalizeInterval(intervalMs);
  const bucket = retainBucket(ms);
  let released = false;

  return {
    now:     bucket.now,
    release: () => {
      if (released) {
        return;
      }
      released = true;
      releaseBucket(ms, bucket);
    },
  };
}

/**
 * Subscribe a callback to the shared clock bucket for `intervalMs`.
 * Returns an idempotent unsubscribe function.
 */
export function subscribeNow(intervalMs: number, cb: (now: number) => void): () => void {
  const ms = normalizeInterval(intervalMs);
  const bucket = retainBucket(ms);
  let released = false;

  bucket.listeners.add(cb);

  return () => {
    if (released) {
      return;
    }
    released = true;
    bucket.listeners.delete(cb);
    releaseBucket(ms, bucket);
  };
}

/**
 * Composable for `<script setup>` components: returns a reactive `Ref<number>` ticking every
 * `intervalMs`. When `active` is supplied, the bucket is only retained while `active` is truthy.
 * Automatically releases on unmount.
 */
export function useNow(intervalMs = 1000, active?: Ref<boolean> | (() => boolean)): Ref<number> {
  if (!active) {
    const { now, release } = acquireNow(intervalMs);

    onBeforeUnmount(release);

    return now;
  }

  const local = ref(Date.now());
  let stop: (() => void) | null = null;

  const sync = (on: boolean) => {
    if (on && !stop) {
      local.value = Date.now();
      stop = subscribeNow(intervalMs, (t) => {
        local.value = t;
      });
    } else if (!on && stop) {
      stop();
      stop = null;
    }
  };

  watch(active, (on) => sync(Boolean(on)), { immediate: true });
  onBeforeUnmount(() => sync(false));

  return local;
}
