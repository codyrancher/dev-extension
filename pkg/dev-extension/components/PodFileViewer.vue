<script>
import { statPodPath, listPodDir, readPodFileBase64 } from '../pod';
import { renderMarkdown } from '../chat';
import { highlight, languageFor, looksLikeDiff } from '../highlight';
import { readLook, writeLook } from '../look';
import DevModal from './DevModal.vue';
import ZoomStage from './ZoomStage.vue';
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

  components: { DevModal, VideoPlayer, ZoomStage },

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
      /** Rendered (markdown as a page, code and diffs highlighted) or raw: the shared look's choice. */
      mode: readLook().files,
      // How far in an image is, as ZoomStage reports it: the whole reason to open a screenshot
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

  methods: {
    async load() {
      this.loading = true;
      this.error = '';
      this.entries = [];
      this.text = '';
      this.dataUrl = '';
      this.base64 = '';

      try {
        const stat = await statPodPath(this.target, this.current);

        this.kind = stat.kind;
        this.size = stat.size;

        if (stat.kind === 'none') {
          this.error = 'not readable from this pod';
        } else if (stat.kind === 'dir') {
          this.entries = await listPodDir(this.target, this.current);
        } else {
          const base64 = await readPodFileBase64(this.target, this.current);

          this.base64 = base64;
          if (this.isImage || this.isVideo || this.isAudio || this.isPdf) {
            this.dataUrl = `data:${ MIME[this.extension] || 'application/octet-stream' };base64,${ base64 }`;
          } else {
            // Text is the fallback for anything without a media extension, because a file a
            // session printed the path of is far more often readable than not.
            this.text = decodeURIComponent(escape(atob(base64)));
          }
        }
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loading = false;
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
  <DevModal
    size="large"
    :title="current"
    @close="$emit('close')"
  >
    <template #title>
      <button
        v-if="parent"
        class="btn role-tertiary btn-sm"
        @click="current = parent"
      >
        <i class="icon icon-chevron-left" /> Up
      </button>
      <code
        class="pfv__path"
        :title="current"
      ><span class="pfv__path-full">{{ current }}</span><span class="pfv__path-short">{{ baseName }}</span></code>
    </template>
    <template #head>
      <!--
        The mouse instructions and the zoom, split, because only one of them survives a
        phone: "scroll to zoom, drag to pan, double-click to reset" is advice for a pointer
        nobody holding a phone has, and at 390px it was pushing the close button off the
        header and the path down to a single "/".
      -->
      <span
        v-if="isImage"
        class="text-muted pfv__hint"
      >scroll to zoom &middot; drag to pan &middot; double-click to zoom or fit</span>
      <span
        v-if="isImage"
        class="text-muted pfv__zoom"
      >{{ Math.round(scale * 100) }}%</span>
      <span
        v-if="kind === 'file' && text && renderable"
        class="pfv__modes"
        role="group"
        aria-label="How to show the file"
      >
        <button
          v-for="m in ['rendered', 'raw']"
          :key="m"
          type="button"
          class="btn btn-sm"
          :class="mode === m ? 'role-primary' : 'role-tertiary'"
          @click="setMode(m)"
        >
          {{ m }}
        </button>
      </span>
      <button
        v-if="kind === 'file' && base64 && !loading"
        type="button"
        class="btn btn-sm role-tertiary pfv__download"
        data-testid="pod-file-download"
        :title="`Download ${ baseName }`"
        :aria-label="`Download ${ baseName }`"
        @click="download"
      >
        <i class="icon icon-download" /> Download
      </button>
    </template>

    <div class="pfv__body">
      <div v-if="loading">
        Loading&hellip;
      </div>
      <div
        v-else-if="error"
        class="text-error"
      >
        {{ error }}
      </div>

      <ul
        v-else-if="kind === 'dir'"
        class="pfv__list"
      >
        <li
          v-for="entry in entries"
          :key="entry.name"
        >
          <button
            class="pfv__entry"
            @click="open(entry)"
          >
            <i :class="entry.dir ? 'icon icon-folder' : 'icon icon-file'" />
            {{ entry.name }}
          </button>
        </li>
        <li v-if="!entries.length">
          <span class="text-muted">empty</span>
        </li>
      </ul>

      <!-- Keyed by the file, so each one opens fitted. See ZoomStage. -->
      <ZoomStage
        v-else-if="isImage"
        :key="current"
        class="pfv__stage"
        @zoom="scale = $event"
      >
        <img
          :src="dataUrl"
          draggable="false"
        >
      </ZoomStage>
      <!-- The one player, as everywhere a recording plays. See VideoPlayer. -->
      <VideoPlayer
        v-else-if="isVideo"
        :src="dataUrl"
        class="pfv__media"
      />
      <audio
        v-else-if="isAudio"
        :src="dataUrl"
        controls
        class="pfv__media"
      />
      <iframe
        v-else-if="isPdf"
        :src="dataUrl"
        class="pfv__pdf"
      />
      <div
        v-else-if="mode === 'rendered' && isMarkdown"
        class="pfv__md"
        v-html="rendered"
      />
      <pre
        v-else-if="mode === 'rendered' && language"
        class="pfv__text"
      ><code
        class="hljs"
        v-html="rendered"
      /></pre>
      <pre
        v-else
        class="pfv__text"
      >{{ text }}</pre>
    </div>
  </DevModal>
</template>

<style lang="scss" scoped>
.pfv__path {
  flex: 1 1 auto;
  font-size: 13px;
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pfv__hint,
.pfv__zoom {
  flex: 0 0 auto;
  white-space: nowrap;
}

.pfv__path-short { display: none; }

@media (max-width: 760px) {
  // Advice for a pointer, on a device that has none.
  .pfv__hint { display: none; }

  /*
   * The name rather than the path.
   *
   * The first version of this truncated the front with `direction: rtl`, which is bidi working
   * correctly and not as wanted: the leading "/" is a neutral character, so it was reordered to
   * the visual end and the header read "…pad/conv-closed.png/". The name is the part that
   * identifies the file anyway, and the whole path is on the title.
   */
  .pfv__path-full { display: none; }
  .pfv__path-short { display: inline; }
}

// The panel's height, whatever is in it: a stage or a PDF fills what is left under the header.
.pfv__body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 12px;
  overflow: auto;
}

.pfv__body > .pfv__stage,
.pfv__body > .pfv__pdf {
  flex: 1 1 auto;
  min-height: 0;
  height: auto;
}

.pfv__list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.pfv__entry {
  background: none;
  border: none;
  color: var(--link);
  cursor: pointer;
  padding: 4px 0;
  font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
}

// The picture's room in the panel.
.pfv__stage { height: 72vh; }

.pfv__hint {
  font-size: 11px;
  white-space: nowrap;
}

.pfv__media {
  width: 100%;
}

.pfv__pdf {
  width: 100%;
  height: 72vh;
  border: none;
}

.pfv__modes {
  display: inline-flex;
  gap:     4px;
  flex:    0 0 auto;
}

/* Beside the modes, the last thing before the close: an action on the file, not a way of showing it. */
.pfv__download {
  display:     inline-flex;
  flex:        0 0 auto;
  align-items: center;
  gap:         4px;
  white-space: nowrap;
}

.pfv__md {
  padding:     4px 8px;
  line-height: 1.5;
  max-width:   900px;

  :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) { margin: 16px 0 8px; line-height: 1.25; }
  :deep(h1) { font-size: 22px; } :deep(h2) { font-size: 19px; } :deep(h3) { font-size: 16px; } :deep(h4), :deep(h5), :deep(h6) { font-size: 14px; }
  :deep(p) { margin: 0 0 10px; }
  :deep(ul), :deep(ol) { margin: 0 0 10px; padding-left: 22px; }
  :deep(li) { margin: 2px 0; }
  :deep(code) { font-size: 12px; background: var(--box-bg); padding: 1px 4px; border-radius: var(--dev-r-xs); }
  :deep(pre) { background: var(--box-bg); border: 1px solid var(--border); border-radius: var(--r-sm); padding: 8px 10px; overflow-x: auto; }
  :deep(pre code) { background: transparent; padding: 0; }
  :deep(table) { border-collapse: collapse; margin: 0 0 10px; }
  :deep(th), :deep(td) { border: 1px solid var(--border); padding: 4px 8px; }
  :deep(blockquote) { margin: 0 0 10px; padding-left: 10px; border-left: 3px solid var(--border); color: var(--muted); }
  :deep(hr) { border: 0; border-top: 1px solid var(--border); margin: 12px 0; }
}

.pfv__text {
  margin: 0;
  white-space: pre;
  font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
  font-size: 12px;
}
</style>
