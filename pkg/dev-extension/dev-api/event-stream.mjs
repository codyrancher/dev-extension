// Following a server-sent event stream: agents-api's, external-services-api's and the live build's are read by this one.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `eventStream` or
// `EVENT_STREAM_`.

/** More than any frame these services send (a whole list, once): past it the stream is not one of theirs. */
export const EVENT_STREAM_FRAME_MAX = 8 * 1024 * 1024;

/**
 * The frames in what a stream has sent so far, and the part after the last whole one: each event's `data:` lines,
 * joined and read as JSON. Comments (`: beat`) say only that it is still there, and data that is not JSON is skipped.
 *
 * @returns {{ frames: object[], rest: string }}
 */
export function eventStreamFrames(buffer) {
  const chunks = String(buffer || '').split(/\r?\n\r?\n/);
  const rest = chunks.pop();
  const frames = [];

  for (const chunk of chunks) {
    const data = chunk.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');

    if (!data) {
      continue;
    }
    try {
      frames.push(JSON.parse(data));
    } catch { /* not a frame of its: skipped, and the stream goes on */ }
  }

  return { frames, rest };
}

/**
 * Follow a stream: `onFrame` with each frame until `who` closes it, nothing arrives for `silentMs`, or `signal` aborts.
 * Resolves with why it ended and never throws. `open(signal)` makes the request and answers its body, or a string that
 * says why it may not be read; `log` hears of a frame `onFrame` could not take, which does not end the stream.
 */
export async function eventStreamFollow({
  open, onFrame, signal, silentMs, who = 'the service', frameMax = EVENT_STREAM_FRAME_MAX, log = () => {},
}) {
  const stop = new AbortController();
  const halt = () => stop.abort();
  let silent = false;
  let timer = null;
  const quiet = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      silent = true;
      stop.abort();
    }, silentMs);
  };

  signal?.addEventListener('abort', halt);
  try {
    quiet();
    const body = await open(stop.signal);

    if (typeof body === 'string') {
      return body;
    }
    const decoder = new TextDecoder();
    let buffer = '';

    for await (const chunk of body) {
      quiet();
      buffer += decoder.decode(chunk, { stream: true });
      if (buffer.length > frameMax) {
        return `a frame ran past ${ frameMax } bytes`;
      }
      const { frames, rest } = eventStreamFrames(buffer);

      buffer = rest;
      for (const frame of frames) {
        try {
          onFrame(frame);
        } catch (e) {
          log(e?.message || e);
        }
      }
    }

    return `${ who } closed it`;
  } catch (e) {
    if (silent) {
      return `nothing arrived for ${ Math.round(silentMs / 1000) }s`;
    }
    if (signal?.aborted) {
      return 'it was stopped';
    }
    const cause = e?.cause || e;

    return `it failed (${ cause?.code || cause?.message || e?.message || e })`;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', halt);
    // Whatever ended it, the connection goes with it: a return from inside the loop leaves it open.
    stop.abort();
  }
}
