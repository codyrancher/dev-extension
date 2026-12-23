// Turn filesystem paths and `file://` links in rendered chat HTML into clickable PodFileViewer
// links (with inline media placeholders for images and videos). Supports both plain paths (Claude)
// and markdown `[label](file:///path#L10)` / bare `file:///path` links (Antigravity).

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const VIDEO_EXT = /\.(webm|mp4|mov|mkv)$/i;

const PATH_RE = /(^|[^\w"'=/:@.-])((?:~|\/(?:workspaces?|app|tmp|home|root|etc|var|usr|opt|srv|mnt|data))\/[^\s<>"'`)\]&;]*[^\s<>"'`)\]&;.,:!?])/g;
const FILE_LINK_RE = /\[([^\]]+)\]\(file:\/\/(\/[^)\s<]+)\)/g;
const BARE_FILE_URI_RE = /(^|[^\w"'=/:@.-])file:\/\/(\/[^\s<>"'`)\]&;]*[^\s<>"'`)\]&;.,:!?])/g;

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function mediaKind(path) {
  return IMAGE_EXT.test(path) ? 'image' : VIDEO_EXT.test(path) ? 'video' : '';
}

/** Where a chat puts what is pasted or dropped into it: `<pane home's parent>/.images/<pane>/`. */
export function isPastedShot(path) {
  return /\/\.images\/[^/]+\/[^/]+$/.test(path);
}

function normalizeFilePath(raw) {
  const withoutFragment = raw.replace(/#.*$/, '');

  try {
    return decodeURIComponent(withoutFragment);
  } catch {
    return withoutFragment;
  }
}

function pathLinkHtml(rawPath, labelHtml) {
  const path = normalizeFilePath(rawPath);
  const kind = mediaKind(path);
  const attr = escapeHtml(path);

  if (kind === 'image' && isPastedShot(path) && !labelHtml) {
    return `<span class="mc-chat__media mc-chat__media--shot" data-path="${ attr }" data-kind="image" role="button" tabindex="0" title="Open ${ attr }" aria-label="Screenshot: ${ attr }"></span>`;
  }
  const thumb = kind ? `<span class="mc-chat__media" data-path="${ attr }" data-kind="${ kind }"></span>` : '';

  return `${ thumb }<a class="mc-chat__path" data-path="${ attr }" title="Open ${ attr }">${ labelHtml || escapeHtml(path) }</a>`;
}

export function linkPaths(html) {
  const withMdFileLinks = html.replace(FILE_LINK_RE, (_, label, rawPath) => pathLinkHtml(rawPath, label));
  const parts = withMdFileLinks.split(/(<[^>]+>)/);
  let inAnchor = 0;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];

    if (part.startsWith('<')) {
      if (/^<a\b/i.test(part)) {
        inAnchor++;
      } else if (/^<\/a\b/i.test(part) && inAnchor > 0) {
        inAnchor--;
      }
      continue;
    }
    if (inAnchor > 0) {
      continue;
    }
    parts[i] = part
      .replace(BARE_FILE_URI_RE, (_, before, rawPath) => `${ before }${ pathLinkHtml(rawPath) }`)
      .replace(PATH_RE, (_, before, path) => `${ before }${ pathLinkHtml(path) }`);
  }

  return parts.join('');
}

/**
 * A press on a page link a chat wrote (chat.ts, appLink): the page through the router, in this tab, without loading the
 * dashboard again. True when it was one. A press for a new tab or window (a modifier key, or not the main button) is
 * left to the browser, as a router link leaves it. The router's paths have no `/dashboard`: that is its base.
 *
 * @param {Event} event
 * @param {{ push(path: string): Promise<unknown> } | undefined} router
 */
export function appLinkPressed(event, router) {
  const link = /** @type {Element} */ (event.target).closest('a[data-app-link]');
  const press = /** @type {MouseEvent} */ (event);

  if (!link || !router || press.button > 0 || press.metaKey || press.ctrlKey || press.shiftKey || press.altKey) {
    return false;
  }
  event.preventDefault();
  router.push(String(link.getAttribute('href')).replace(/^\/dashboard/, '') || '/').catch(() => {});

  return true;
}
