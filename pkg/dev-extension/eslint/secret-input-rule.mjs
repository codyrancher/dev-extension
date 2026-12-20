// lint-ui's rule that every secret goes in UiSecretInput (onboarding P3, S-1), as a module a test can import
// without running the linter (scripts/lint-ui.mjs runs it over every page and feature component).

/**
 * Every secret goes in UiSecretInput (onboarding P3, S-1): a plain field for one shows it in the clear, to the page,
 * to assistive technology and to a recording. A UiInput, UiTextarea, LabeledInput or raw input/textarea is refused when
 * it is a password field, is bound to a key of the secret list, or is named for a token, password or code. Every file,
 * allowlisted or not.
 */
export const SECRET_INPUT_KEYS = ['GH_TOKEN', 'JIRA_TOKEN', 'CONFLUENCE_TOKEN', 'FIGMA_API_KEY', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH', 'PRIME_REGISTRY_PASSWORD', 'RANCHER_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_OAUTH_CLIENT_SECRET', 'MACHINE_PASSWORD'];

export function secretInputIssues(src) {
  const issues = [];
  const open = /<(UiInput|UiTextarea|LabeledInput|input|textarea)\b/g;
  let m;

  while ((m = open.exec(src))) {
    let at = m.index + m[0].length;
    let quote = '';

    for (; at < src.length; at++) {
      const ch = src[at];

      if (quote) {
        quote = ch === quote ? '' : quote;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    const attrs = src.slice(m.index + m[0].length, at);
    const password = /(?:^|\s)type="password"|(?:^|\s):type="[^"]*password/.test(attrs);
    const key = SECRET_INPUT_KEYS.find((k) => attrs.includes(k));
    const named = /(?:label|aria-label|placeholder|name|data-testid)="[^"]*(?:token|password|two-factor|one-time code|secret access key)[^"]*"/i.test(attrs);

    if (password || key || named) {
      issues.push({
        line: src.slice(0, m.index).split('\n').length, col: 1, rule: 'dev/secret-input', message: `${ m[1] } for a secret${ key ? ` (${ key })` : '' }: a token, password or code goes in UiSecretInput, masked and marked data-secret`,
      });
    }
  }

  return issues;
}
