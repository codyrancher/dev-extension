<script>
import { statPodPath, listPodDir, readPodFileBase64 } from '../pod';
import { renderMarkdown } from '../chat';
import { highlight, languageFor, looksLikeDiff } from '../highlight';
import { readLook, writeLook } from '../look';
import {
  Box, Row, Stack, UiButton, UiCode, UiFrame, UiImage, UiMedia, UiModal, UiRichText, UiText, UiZoomStage,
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
 * Opened by clicking a path the session printed. A directory lists and can be walked, which is
 * what makes a printed output directory worth clicking at all.
 */
export default {
  name: 'PodFileViewer',

  components: {
    Box, Row, Stack, UiButton, UiCode, UiFrame, UiImage, UiMedia, UiModal, UiRichText, UiText, VideoPlayer, UiZoomStage,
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
    return {
      current: this.path, kind: '', size: 0, entries: [], text: '', dataUrl: '',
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
    };
  },

  computed: {
    /** The file's own name, which is what identifies it when there is no room for the path. */
    baseName() {
      return String(this.current || '').split('/').filter(Boolean).pop() || this.current;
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
  },

  watch: {
    current: {
      immediate: true,
      handler() {
        this.load();
      },
    },
  },

  beforeUnmount() {
    this.reads++;
    this.revokeBlob();
  },

  methods: {
    revokeBlob() {
      if (this.blobUrl) {
        URL.revokeObjectURL(this.blobUrl);
        this.blobUrl = '';
      }
    },

    async load() {
      const mine = ++this.reads;

      this.revokeBlob();
      this.loading = true;
      this.error = '';
      this.entries = [];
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
          const entries = await listPodDir(this.target, this.current);

          if (mine === this.reads) {
            this.entries = entries;
          }
        } else {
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

    open(entry) {
      this.current = `${ this.current.replace(/\/+$/, '') }/${ entry.name }`;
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
    :title="current"
    @close="$emit('close')"
  >
    <template #title>
      <Row
        gap="2"
        align="center"
      >
        <UiButton
          v-if="parent"
          variant="tertiary"
          size="small"
          left-icon="icon-chevron-left"
          @click="current = parent"
        >
          Up
        </UiButton>
        <UiCode :title="current">{{ current }}</UiCode>
      </Row>
    </template>
    <template #head>
      <Row
        gap="2"
        align="center"
      >
        <UiText
          v-if="isImage"
          size="xs"
          tone="muted"
        >
          scroll to zoom &middot; drag to pan &middot; double-click to zoom or fit
        </UiText>
        <UiText
          v-if="isImage"
          size="xs"
          tone="muted"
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

    <Box
      pad="3"
      fill
      scroll="both"
    >
      <UiText
        v-if="loading"
        as="div"
        tone="muted"
      >
        Loading&hellip;
      </UiText>
      <UiText
        v-else-if="error"
        as="div"
        tone="error"
      >
        {{ error }}
      </UiText>

      <Stack
        v-else-if="kind === 'dir'"
        gap="1"
      >
        <Row
          v-for="entry in entries"
          :key="entry.name"
          align="center"
        >
          <UiButton
            variant="link"
            size="small"
            :left-icon="entry.dir ? 'icon-folder' : 'icon-file'"
            @click="open(entry)"
          >
            {{ entry.name }}
          </UiButton>
        </Row>
        <UiText
          v-if="!entries.length"
          tone="muted"
        >
          empty
        </UiText>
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
  </UiModal>
</template>
