<script>
import { statPodPath, listPodDirDetailed, readPodFileBase64 } from '../pod';
import { renderMarkdown } from '../chat';
import { highlight, languageFor, looksLikeDiff } from '../highlight';
import { readLook, writeLook } from '../look';
import { NarrowMixin } from '../design/narrow';
import {
  childPath, crumbs, humanSize, navBack, navCanBack, navCanForward, navCurrent, navForward, navInit, navNormalize, navPush, navReplace, podFileIcon, podFileKind, siblingCycle,
} from '../pod-file-nav.mjs';
import {
  Box, Divider, Row, Stack, UiBreadcrumbs, UiButton, UiCode, UiEmptyState, UiFrame, UiIcon, UiIconButton, UiImage, UiLoading, UiMedia, UiModal, UiRichText, UiRowTable, UiText, UiZoomStage,
} from '../ui';
import VideoPlayer from './VideoPlayer.vue';

// What a browser can show inline. Anything else is named and sized rather than guessed at.
const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'];
const VIDEO = ['mp4', 'webm', 'mov', 'mkv'];
const AUDIO = ['mp3', 'wav', 'ogg', 'm4a', 'flac'];
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac',
  pdf: 'application/pdf',
};

/**
 * A file, or a directory, from inside the pod the terminal is attached to.
 *
 * Opened by clicking a path the session printed. A directory lists and can be walked, with
 * in-viewer Back/Forward history (including Mouse 4/5) and Previous/Next sibling file cycling.
 */
export default {
  name: 'PodFileViewer',

  mixins: [NarrowMixin],

  components: {
    Box, Divider, Row, Stack, UiBreadcrumbs, UiButton, UiCode, UiEmptyState, UiFrame, UiIcon, UiIconButton, UiImage, UiLoading, UiMedia, UiModal, UiRichText, UiRowTable, UiText, VideoPlayer, UiZoomStage,
  },

  props: {
    pod:  { type: String, required: true },
    path: { type: String, required: true },
    /** Which container and namespace to read from; the agent pod's unless told otherwise. */
    container: { type: String, default: undefined },
    namespace: { type: String, default: undefined },
    /** The pane's home in that pod, which the read runs with. */
    home: { type: String, default: undefined },
  },

  emits: ['close'],

  data() {
    const initial = navNormalize(this.path) || this.path;

    return {
      nav: navInit(initial), current: initial, kind: '', size: 0, entries: [], text: '', dataUrl: '',
      /** The file as read, base64: what Download saves, byte for byte, whatever the view made of it. */
      base64: '',
      loading: true, error: '',
      /** Which read is the newest: an older one that lands late fills nothing. */
      reads: 0,
      /** Object URL created for media playback/display, revoked on reload or unmount. */
      blobUrl: '',
      /** Rendered (markdown as a page, code and diffs highlighted) or raw: the shared look's choice. */
      mode: readLook().files,
      // How far in an image is, as UiZoomStage reports it: the whole reason to open a screenshot
      // from a terminal is to read the small print in one corner of it.
      scale: 1,
      /** Cached directory listings keyed by normalized path so Prev/Next works without re-listing. */
      dirCache: {},
      dirLoading: {},
      alive: true,
    };
  },

  computed: {
    normCurrent() {
      return navNormalize(this.current) || '/';
    },

    /** The file's own name, which is what identifies it when there is no room for the path. */
    baseName() {
      return String(this.normCurrent || '').split('/').filter(Boolean).pop() || this.normCurrent;
    },

    pathCrumbs() {
      return crumbs(this.normCurrent);
    },

    crumbItems() {
      return this.pathCrumbs.map((c) => ({ label: c.name, value: c.path }));
    },

    canBack() {
      return navCanBack(this.nav);
    },

    canForward() {
      return navCanForward(this.nav);
    },

    target() {
      return {
        pod: this.pod, container: this.container, namespace: this.namespace, home: this.home,
      };
    },

    extension() {
      return (this.current.split('/').pop() || '').split('.').slice(1).pop()?.toLowerCase() || '';
    },
    isImage() {
      return IMAGE.includes(this.extension);
    },
    isVideo() {
      return VIDEO.includes(this.extension);
    },
    isAudio() {
      return AUDIO.includes(this.extension);
    },
    isPdf() {
      return this.extension === 'pdf';
    },
    isMarkdown() {
      return ['md', 'markdown', 'mdx'].includes(this.extension);
    },

    /** The language the text is highlighted in when rendered; a diff is a diff whatever its name. */
    language() {
      if (looksLikeDiff(this.text)) {
        return 'diff';
      }

      return languageFor(this.current);
    },

    /** Rendered text: markdown as HTML, else code highlighted. Escaped either way. */
    rendered() {
      if (this.isMarkdown) {
        return renderMarkdown(this.text);
      }

      return highlight(this.text, this.language);
    },

    /** Whether rendering would change anything for this file - a plain text file is the same both ways. */
    renderable() {
      return this.isMarkdown || !!this.language;
    },

    parent() {
      const trimmed = this.current.replace(/\/+$/, '');
      const at = trimmed.lastIndexOf('/');

      return at > 0 ? trimmed.slice(0, at) : at === 0 ? '/' : '';
    },

    siblings() {
      if (this.kind !== 'file' || !this.parent) {
        return {
          index: -1, total: 0, prev: null, next: null,
        };
      }

      const cached = this.dirCache[navNormalize(this.parent)];

      if (!cached) {
        return {
          index: -1, total: 0, prev: null, next: null,
        };
      }

      return siblingCycle(cached, this.normCurrent, { wrap: true });
    },

    entryRows() {
      return this.entries.map((entry) => ({
        ...entry,
        key:  entry.name,
        kind: podFileKind(entry.name, entry.dir),
      }));
    },
  },

  watch: {
    current: {
      immediate: true,
      handler() {
        this.load();
      },
    },
  },

  mounted() {
    if (typeof window !== 'undefined') {
      window.addEventListener('mousedown', this.onMouseNav, { capture: true });
      window.addEventListener('mouseup', this.onMouseNav, { capture: true });
      window.addEventListener('auxclick', this.onMouseNav, { capture: true });
      window.addEventListener('keydown', this.onKeyNav, { capture: true });
    }
  },

  beforeUnmount() {
    this.alive = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousedown', this.onMouseNav, { capture: true });
      window.removeEventListener('mouseup', this.onMouseNav, { capture: true });
      window.removeEventListener('auxclick', this.onMouseNav, { capture: true });
      window.removeEventListener('keydown', this.onKeyNav, { capture: true });
    }
    this.reads++;
    this.revokeBlob();
  },

  methods: {
    humanSize,
    podFileIcon,

    revokeBlob() {
      if (this.blobUrl) {
        URL.revokeObjectURL(this.blobUrl);
        this.blobUrl = '';
      }
    },

    ensureParentCached(dir) {
      const norm = navNormalize(dir);

      if (!norm || this.dirCache[norm] || this.dirLoading[norm]) {
        return;
      }
      this.dirLoading = { ...this.dirLoading, [norm]: true };
      Promise.resolve(listPodDirDetailed(this.target, norm))
        .then((entries) => {
          if (this.alive && Array.isArray(entries)) {
            this.dirCache = { ...this.dirCache, [norm]: entries };
          }
        })
        .catch(() => {})
        .finally(() => {
          if (this.dirLoading[norm]) {
            const next = { ...this.dirLoading };

            delete next[norm];
            this.dirLoading = next;
          }
        });
    },

    async load() {
      const mine = ++this.reads;

      this.revokeBlob();
      this.loading = true;
      this.error = '';
      this.entries = [];
      this.scale = 1;
      this.text = '';
      this.dataUrl = '';
      this.base64 = '';

      try {
        const stat = await statPodPath(this.target, this.current);

        if (mine !== this.reads) {
          return;
        }
        this.kind = stat.kind;
        this.size = stat.size;

        if (stat.kind === 'none') {
          this.error = 'not readable from this pod';
        } else if (stat.kind === 'dir') {
          const entries = await listPodDirDetailed(this.target, this.current);

          if (mine === this.reads) {
            this.entries = entries;
            this.dirCache = { ...this.dirCache, [navNormalize(this.current)]: entries };
          }
        } else {
          if (this.parent) {
            this.ensureParentCached(this.parent);
          }
          const base64 = await readPodFileBase64(this.target, this.current);

          if (mine !== this.reads) {
            return;
          }
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

          this.base64 = base64;
          if (this.isImage || this.isVideo || this.isAudio || this.isPdf) {
            const type = MIME[this.extension] || 'application/octet-stream';

            this.blobUrl = URL.createObjectURL(new Blob([bytes], { type }));
            this.dataUrl = this.blobUrl;
          } else {
            // Text is the fallback for anything without a media extension, because a file a
            // session printed the path of is far more often readable than not.
            const text = new TextDecoder().decode(bytes);

            if (text.includes('\0')) {
              this.error = 'This file is not text. Download it to open it.';
            } else {
              this.text = text;
            }
          }
        }
      } catch (e) {
        if (mine === this.reads) {
          this.error = e.message || String(e);
        }
      } finally {
        if (mine === this.reads) {
          this.loading = false;
        }
      }
    },

    go(path) {
      const next = navNormalize(path);

      if (!next || next === this.normCurrent) {
        return;
      }
      this.nav = navPush(this.nav, next);
      this.current = navCurrent(this.nav);
    },

    goBack() {
      if (!navCanBack(this.nav)) {
        return;
      }
      this.nav = navBack(this.nav);
      this.current = navCurrent(this.nav);
    },

    goForward() {
      if (!navCanForward(this.nav)) {
        return;
      }
      this.nav = navForward(this.nav);
      this.current = navCurrent(this.nav);
    },

    goUp() {
      if (this.parent) {
        this.go(this.parent);
      }
    },

    stepSibling(delta) {
      if (this.kind !== 'file') {
        return;
      }
      const next = delta < 0 ? this.siblings.prev : this.siblings.next;

      if (!next) {
        return;
      }
      // Replace the active history entry so Back / Mouse 4 returns straight to the directory.
      this.nav = navReplace(this.nav, next);
      this.current = navCurrent(this.nav);
    },

    open(entry) {
      if (!entry || !entry.name) {
        return;
      }
      this.go(childPath(this.normCurrent, entry.name));
    },

    onMouseNav(event) {
      if (!event || (event.button !== 3 && event.button !== 4)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'mouseup') {
        if (event.button === 3) {
          this.goBack();
        } else {
          this.goForward();
        }
      }
    },

    onKeyNav(event) {
      if (!event || event.defaultPrevented) {
        return;
      }
      const tag = event.target?.tagName?.toLowerCase?.() || '';

      if (tag === 'input' || tag === 'textarea' || tag === 'select' || event.target?.isContentEditable) {
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          this.goBack();
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          this.goForward();
        }

        return;
      }
      if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && this.kind === 'file' && this.siblings.total > 1) {
        if (tag === 'video' || tag === 'audio') {
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          this.stepSibling(-1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          this.stepSibling(1);
        }
      }
    },

    /**
     * Save the file being shown, under its own name: the bytes the pod gave, not the rendered page
     * or the highlighted text. A pod's file is otherwise only reachable from a terminal in that pod.
     */
    download() {
      if (!this.base64) {
        return;
      }
      const bytes = Uint8Array.from(atob(this.base64), (c) => c.charCodeAt(0));
      const type = MIME[this.extension] || (this.text ? 'text/plain' : 'application/octet-stream');
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      const a = document.createElement('a');

      a.href = url;
      a.download = this.baseName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // After the click has handed the file to the browser; revoking at once can cancel it.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },

    /** The choice is the shared look's, so every pane's viewer opens the same way next time. */
    setMode(mode) {
      this.mode = mode;
      writeLook({ ...readLook(), files: mode });
    },
  },
};
</script>

<template>
  <UiModal
    size="large"
    fill
    :padded="false"
    head-controls
    :title="baseName"
    testid="pod-file-viewer"
    @close="$emit('close')"
  >
    <template #title>
      <UiText
        size="lg"
        weight="semibold"
        truncate
      >
        {{ baseName }}
      </UiText>
    </template>
    <template #head>
      <Row
        gap="2"
        align="center"
      >
        <Box
          v-if="isImage"
          only="wide"
        >
          <UiText
            size="xs"
            tone="muted"
          >
            scroll to zoom &middot; drag to pan &middot; double-click to zoom or fit
          </UiText>
        </Box>
        <UiText
          v-if="isImage"
          size="xs"
          tone="muted"
          tabular
          nowrap
        >
          {{ Math.round(scale * 100) }}%
        </UiText>
        <Row
          v-if="kind === 'file' && text && renderable"
          gap="1"
          role="group"
          aria-label="How to show the file"
        >
          <UiButton
            v-for="m in ['rendered', 'raw']"
            :key="m"
            size="small"
            :variant="mode === m ? 'primary' : 'tertiary'"
            @click="setMode(m)"
          >
            {{ m }}
          </UiButton>
        </Row>
        <UiButton
          v-if="kind === 'file' && base64 && !loading"
          size="small"
          variant="tertiary"
          left-icon="icon-download"
          data-testid="pod-file-download"
          :title="`Download ${ baseName }`"
          :aria-label="`Download ${ baseName }`"
          @click="download"
        >
          Download
        </UiButton>
      </Row>
    </template>

    <Stack
      gap="0"
      fill
    >
      <Box
        compact
        pad="2"
        pad-inline="3"
        tone="raised"
      >
        <Stack
          v-if="narrow"
          gap="1"
        >
          <Row
            gap="2"
            align="center"
            justify="between"
          >
            <Row
              gap="1"
              align="center"
              role="group"
              aria-label="History"
            >
              <UiIconButton
                icon="icon-chevron-left"
                size="bar"
                aria-label="Back"
                hint="Back (Mouse 4 / Alt+Left)"
                :disabled="!canBack"
                data-testid="pod-file-back"
                @click="goBack"
              />
              <UiIconButton
                icon="icon-chevron-right"
                size="bar"
                aria-label="Forward"
                hint="Forward (Mouse 5 / Alt+Right)"
                :disabled="!canForward"
                data-testid="pod-file-forward"
                @click="goForward"
              />
              <UiIconButton
                icon="icon-chevron-up"
                size="bar"
                aria-label="Up one directory"
                hint="Up one directory"
                :disabled="!parent"
                data-testid="pod-file-up"
                @click="goUp"
              />
            </Row>

            <Row
              v-if="kind === 'file' && siblings.total > 1"
              gap="1"
              align="center"
              role="group"
              aria-label="Files in this folder"
            >
              <UiButton
                variant="tertiary"
                size="small"
                reach
                left-icon="icon-chevron-left"
                aria-label="Previous file"
                data-testid="pod-file-prev"
                @click="stepSibling(-1)"
              >
                Prev
              </UiButton>
              <UiText
                size="xs"
                tone="muted"
                tabular
                nowrap
                data-testid="pod-file-pos"
              >
                {{ siblings.index + 1 }} of {{ siblings.total }}
              </UiText>
              <UiButton
                variant="tertiary"
                size="small"
                reach
                right-icon="icon-chevron-right"
                aria-label="Next file"
                data-testid="pod-file-next"
                @click="stepSibling(1)"
              >
                Next
              </UiButton>
            </Row>
          </Row>

          <UiBreadcrumbs
            :items="crumbItems"
            mono
            data-testid="pod-file-crumbs"
            @select="go"
          />
        </Stack>

        <Row
          v-else
          gap="2"
          align="center"
          wrap
        >
          <Row
            gap="1"
            align="center"
            role="group"
            aria-label="History"
          >
            <UiIconButton
              icon="icon-chevron-left"
              size="bar"
              aria-label="Back"
              hint="Back (Mouse 4 / Alt+Left)"
              :disabled="!canBack"
              data-testid="pod-file-back"
              @click="goBack"
            />
            <UiIconButton
              icon="icon-chevron-right"
              size="bar"
              aria-label="Forward"
              hint="Forward (Mouse 5 / Alt+Right)"
              :disabled="!canForward"
              data-testid="pod-file-forward"
              @click="goForward"
            />
            <UiIconButton
              icon="icon-chevron-up"
              size="bar"
              aria-label="Up one directory"
              hint="Up one directory"
              :disabled="!parent"
              data-testid="pod-file-up"
              @click="goUp"
            />
          </Row>

          <Box
            fill
            min-width="160px"
          >
            <UiBreadcrumbs
              :items="crumbItems"
              mono
              data-testid="pod-file-crumbs"
              @select="go"
            />
          </Box>

          <Row
            v-if="kind === 'file' && siblings.total > 1"
            gap="1"
            align="center"
            role="group"
            aria-label="Files in this folder"
          >
            <UiButton
              variant="tertiary"
              size="small"
              reach
              left-icon="icon-chevron-left"
              aria-label="Previous file"
              data-testid="pod-file-prev"
              @click="stepSibling(-1)"
            >
              Prev
            </UiButton>
            <UiText
              size="xs"
              tone="muted"
              tabular
              nowrap
              data-testid="pod-file-pos"
            >
              {{ siblings.index + 1 }} of {{ siblings.total }}
            </UiText>
            <UiButton
              variant="tertiary"
              size="small"
              reach
              right-icon="icon-chevron-right"
              aria-label="Next file"
              data-testid="pod-file-next"
              @click="stepSibling(1)"
            >
              Next
            </UiButton>
          </Row>
        </Row>
      </Box>

      <Divider />

      <Box
        pad="3"
        fill
        scroll="both"
      >
        <UiLoading
          v-if="loading"
          inline
          label="Loading…"
        />
        <UiEmptyState
          v-else-if="error"
          state="error"
          :description="error"
          fill
        />

        <Stack
          v-else-if="kind === 'dir'"
          gap="2"
          fill
        >
          <Row
            v-if="entries.length"
            justify="between"
            align="center"
          >
            <UiText
              size="xs"
              tone="muted"
              tabular
              data-testid="pod-file-count"
            >
              {{ entries.length }} {{ entries.length === 1 ? 'item' : 'items' }}
            </UiText>
          </Row>
          <UiRowTable
            v-if="entries.length"
            :columns="['minmax(0, 1fr)', 'auto']"
            :rows="entryRows"
            label="Directory contents"
            press
            @press="open"
          >
            <template #cell="{ row, col }">
              <Row
                v-if="col === 0"
                gap="2"
                align="center"
              >
                <UiIcon
                  :name="podFileIcon(row.kind)"
                  size="sm"
                  :tone="row.dir ? 'accent' : 'muted'"
                />
                <Box
                  fill
                  min-width="0"
                >
                  <UiButton
                    variant="link"
                    size="small"
                    flush
                    @click="open(row)"
                  >
                    <UiText
                      mono
                      size="sm"
                      truncate
                      :title="row.name"
                    >
                      {{ row.name }}
                    </UiText>
                  </UiButton>
                </Box>
              </Row>
              <Row
                v-else
                justify="end"
              >
                <UiText
                  v-if="!row.dir && Number.isFinite(row.size)"
                  size="xs"
                  tone="muted"
                  mono
                  tabular
                  nowrap
                >
                  {{ humanSize(row.size) }}
                </UiText>
              </Row>
            </template>
          </UiRowTable>
          <UiEmptyState
            v-else
            icon="icon-folder"
            description="This folder is empty."
            fill
          />
        </Stack>

        <!-- Keyed by the file, so each one opens fitted. See UiZoomStage. -->
        <UiZoomStage
          v-else-if="isImage"
          :key="current"
          @zoom="scale = $event"
        >
          <UiImage
            :src="dataUrl"
            :alt="baseName"
            draggable="false"
          />
        </UiZoomStage>
        <!-- The one player, as everywhere a recording plays. See VideoPlayer. -->
        <VideoPlayer
          v-else-if="isVideo"
          :src="dataUrl"
        />
        <UiMedia
          v-else-if="isAudio"
          kind="audio"
          :src="dataUrl"
          controls
        />
        <UiFrame
          v-else-if="isPdf"
          :src="dataUrl"
          :title="baseName"
          fill
        />
        <UiRichText
          v-else-if="mode === 'rendered' && isMarkdown"
          :html="rendered"
        />
        <UiRichText
          v-else-if="mode === 'rendered' && language"
          :html="rendered"
          mono
        />
        <UiCode
          v-else
          block
        >
          {{ text }}
        </UiCode>
      </Box>
    </Stack>
  </UiModal>
</template>
