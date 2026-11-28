// The admin password of a `rancher` tool: made for each tool when it starts, kept in a Secret in the tool's own
// namespace, and read back from there for whoever needs to log in. It used to be one literal default in the
// tool App's values, the same for every tool on every cluster and readable by anybody with this repository.
//
// Pure, and shared: the App's template (lte.ts) names the Secret, and dev-api (renderTool, podTool) makes the
// value and reads it back. Inlined into dev-api, so every top-level name starts with `toolPassword`/`TOOL_PASSWORD_`.

/** The Secret in the tool's namespace, and its key. */
export const TOOL_PASSWORD_SECRET = 'rancher-admin';
export const TOOL_PASSWORD_KEY = 'password';
/** Long enough that nobody guesses it, and only characters every shell and form takes as they are. */
export const TOOL_PASSWORD_LENGTH = 24;

const TOOL_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** A new password from `randomBytes(n)` (node's crypto.randomBytes, or anything that answers n random bytes). */
export function toolPasswordNew(randomBytes) {
  const bytes = randomBytes(TOOL_PASSWORD_LENGTH * 2);
  let out = '';

  // Rejection sampling, so every character is equally likely: 248 is the largest multiple of 56 under 256.
  for (const b of bytes) {
    if (b < 248 && out.length < TOOL_PASSWORD_LENGTH) {
      out += TOOL_PASSWORD_ALPHABET[b % TOOL_PASSWORD_ALPHABET.length];
    }
  }

  return out.length === TOOL_PASSWORD_LENGTH ? out : toolPasswordNew(randomBytes);
}

/** A tool's values with its password made when it is a `rancher` tool and none was given. */
export function toolPasswordValues(kind, values, randomBytes) {
  return kind === 'rancher' && !values?.password ? { ...values, password: toolPasswordNew(randomBytes) } : values;
}

/** The password a tool's Secret holds, '' when it holds none. */
export function toolPasswordOf(secret) {
  const plain = secret?.stringData?.[TOOL_PASSWORD_KEY];

  if (plain) {
    return String(plain);
  }
  const encoded = secret?.data?.[TOOL_PASSWORD_KEY];

  try {
    return encoded ? Buffer.from(String(encoded), 'base64').toString('utf8') : '';
  } catch {
    return '';
  }
}
