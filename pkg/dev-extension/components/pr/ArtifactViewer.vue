<script>
// A piece of evidence, opened over the page: the same viewer the agents extension puts over a
// terminal when a path is clicked (PodFileViewer), fed from a URL rather than from a pod. The
// PR tab's attachments are served by the in-cluster API (reviews.ts, artifactUrl), so what is
// cloned here is the part that matters to a person: the modal, the zoom that lets a screenshot's
// small print be read, the recording that plays in place, and a plain word when the file is
// not there any more.
//
// Every kind of file has a preview, not only the two a browser draws: markdown as the page it
// is, HTML as a page that cannot run anything, source in its language's colours with its lines
// numbered, and a file that is none of those named and sized with a way to take it away. Text
// can also be edited here, when the caller says how it is saved.
import CodeMirror from '@shell/components/CodeMirror';
import VideoPlayer from '../VideoPlayer.vue';
import ask from '../ask';
import { artifactKind, artifactLanguage, editorMode, isTextKind, looksBinary, sizeDisplay } from '../../artifact-kind';
import { highlight } from '../../highlight';
import { renderMarkdown } from '../../chat';
import {
  Box,
  Row,
  UiBanner,
  UiButton,
  UiCode,
  UiDialog,
  UiEmptyState,
  UiFrame,
  UiIcon,
  UiImage,
  UiLink,
  UiLoading,
  UiMedia,
  UiModal,
  UiRichText,
  UiText,
  UiZoomStage,
} from '../../ui';

/** How much text is drawn. More than this is shown in part, and is not offered for editing. */
const TEXT_MAX = 400_000;

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** SHA-256 as hex, or '' where the page is not allowed to hash (a plain-http origin). */
async function sha256(buffer) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', buffer);

    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export default {
  name: 'ArtifactViewer',

  components: {
    Box,
    CodeMirror,
    Row,
    UiBanner,
    UiButton,
    UiCode,
    UiDialog,
    UiEmptyState,
    UiFrame,
    UiIcon,
    UiImage,
    UiLink,
    UiLoading,
    UiMedia,
    UiModal,
    UiRichText,
    UiText,
    VideoPlayer,
    UiZoomStage,
  },

  mixins: [ask],

  props: {
    src:     { type: String, required: true },
    name:    { type: String, required: true },
    caption: { type: String, default: '' },
    /**
     * How an edit is written back: `(text, was) => Promise`, where `was` is the SHA-256 of the
     * bytes that were opened ('' to write whatever is there now). Without it the file is read
     * only - an attachment on GitHub has nowhere to be saved to. A rejection whose `code` is
     * `changed` means the file is no longer what was opened, and the person is asked.
     */
    save:    { type: Function, default: null },
  },

  emits: ['close', 'saved'],

  data() {
    return {
      loading:   true,
      error:     '',
      objectUrl: '',
      text:      '',
      size:      0,
      /** How far in the image is, as UiZoomStage reports it. */
      scale:     1,
      /** The first bytes said it is not text, whatever its name suggested. */
      binary:    false,
      /** What it was served as, for a name that does not say: an image on GitHub is often called `image`. */
      served:    '',
      /** Only part of the text is here, or it is not UTF-8: showing it is fine, saving it would not be. */
      partial:   false,
      /** The hash of the bytes as they were opened, or as they were last saved. */
      sha:       '',
      /** Markdown and HTML as what they render to, or as what was written. */
      mode:      'rendered',
      editing:   false,
      draft:     '',
      saving:    false,
      saveError: '',
      /** The file changed under the editor: the save waits for the person to say which wins. */
      conflict:  false,
      savedAt:   0,
    };
  },

  computed: {
    kind() {
      const named = artifactKind(this.name);

      if (isTextKind(named) && this.served) {
        return this.served;
      }

      return this.binary ? 'binary' : named;
    },
    isImage() {
      return this.kind === 'image';
    },
    isVideo() {
      return this.kind === 'video';
    },
    isAudio() {
      return this.kind === 'audio';
    },
    isPdf() {
      return this.kind === 'pdf';
    },
    isMedia() {
      return this.isImage || this.isVideo || this.isAudio || this.isPdf;
    },
    isText() {
      return isTextKind(this.kind);
    },
    /** Markdown and HTML are two things to look at - the page and its source. Nothing else is. */
    renderable() {
      return this.kind === 'markdown' || this.kind === 'html';
    },
    showPage() {
      return this.renderable && this.mode === 'rendered';
    },
    markdown() {
      return renderMarkdown(this.text);
    },
    code() {
      const language = artifactLanguage(this.name);

      return language ? highlight(this.text, language) : escape(this.text);
    },
    lineNumbers() {
      const lines = this.text.split('\n').length - (this.text.endsWith('\n') ? 1 : 0);

      return Array.from({ length: Math.max(1, lines) }, (_, i) => i + 1).join('\n');
    },
    canEdit() {
      return !!this.save && this.isText && !this.partial && !this.loading && !this.error;
    },
    dirty() {
      return this.editing && this.draft !== this.text;
    },
    editorOptions() {
      const save = () => this.commit();

      return {
        mode:        editorMode(this.name),
        lint:        false,
        extraKeys:   { 'Ctrl-S': save, 'Cmd-S': save },
        // Prose wraps; source keeps its lines, and scrolls.
        lineWrapping: this.kind === 'markdown' || this.kind === 'text',
      };
    },
    baseName() {
      return this.name.split('/').pop() || this.name;
    },
    sizeDisplay() {
      return sizeDisplay(this.size);
    },
  },

  mounted() {
    // Leaving the page with an edit unsaved is asked about, the way closing this is.
    this.onLeave = (event) => {
      if (this.dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', this.onLeave);
    this.load();
  },

  beforeUnmount() {
    window.removeEventListener('beforeunload', this.onLeave);
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
    }
  },

  methods: {
    async load() {
      this.loading = true;
      this.error = '';
      try {
        const response = await fetch(this.src, { credentials: 'same-origin', cache: 'no-store' });

        if (response.status === 404) {
          throw new Error('This file is not in the workspace (any more).');
        }
        if (!response.ok) {
          throw new Error(`The file could not be read (${ response.status }).`);
        }
        const blob = await response.blob();

        this.size = blob.size;
        this.served = ['image', 'video', 'audio'].find((kind) => blob.type.startsWith(`${ kind }/`)) || (blob.type === 'application/pdf' ? 'pdf' : '');
        if (this.isMedia) {
          if (this.objectUrl) {
            URL.revokeObjectURL(this.objectUrl);
          }
          this.objectUrl = URL.createObjectURL(blob);

          return;
        }
        const buffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(buffer);

        this.binary = looksBinary(bytes);
        if (this.binary) {
          return;
        }
        let text;

        this.partial = false;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          // Not UTF-8. Readable with the odd character replaced; written back it would not be the same file.
          text = new TextDecoder('utf-8').decode(bytes);
          this.partial = true;
        }
        if (text.length > TEXT_MAX) {
          text = `${ text.slice(0, TEXT_MAX) }\n… (${ this.sizeDisplay }, shown in part)`;
          this.partial = true;
        }
        this.text = text;
        this.sha = this.partial ? '' : await sha256(buffer);
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loading = false;
      }
    },

    edit() {
      this.draft = this.text;
      this.saveError = '';
      this.conflict = false;
      this.savedAt = 0;
      this.editing = true;
    },

    /** Out of the editor, back to the preview. Asked about first when there is something to lose. */
    async stopEditing() {
      if (this.dirty && !await this.askDiscard()) {
        return;
      }
      this.editing = false;
      this.conflict = false;
      this.saveError = '';
    },

    /** Save the draft. `force` writes over whatever is there, after the person has said to. */
    async commit(force = false) {
      if (!this.editing || this.saving || (!this.dirty && !force)) {
        return;
      }
      const text = this.draft;

      this.saving = true;
      this.saveError = '';
      try {
        await this.save(text, force ? '' : this.sha);
        const bytes = new TextEncoder().encode(text);

        this.text = text;
        this.size = bytes.length;
        this.sha = await sha256(bytes.buffer);
        this.conflict = false;
        this.savedAt = Date.now();
        this.$emit('saved');
      } catch (e) {
        if (e?.code === 'changed') {
          this.conflict = true;
        } else {
          this.saveError = e?.message || String(e);
        }
      } finally {
        this.saving = false;
      }
    },

    /** The file changed underneath: take the workspace's version and drop the edit. */
    async reload() {
      this.editing = false;
      this.conflict = false;
      await this.load();
    },

    /** Every way out of the viewer. With changes it asks first, except ☰ (why 'menu'), which leaves it up under the nav. */
    async close(why) {
      if (this.dirty && (why === 'menu' || !await this.askDiscard())) {
        return;
      }
      this.$emit('close');
    },

    askDiscard() {
      return this.askQuestion({
        title: `Discard your changes to ${ this.baseName }?`, message: 'It is not saved yet.', confirmLabel: 'Discard', danger: true, closeLabel: 'Keep editing',
      });
    },

    resetZoom() {
      this.$refs.zoom?.reset();
    },

  },
};
</script>

<template>
  <UiModal
    size="large"
    :title="name"
    @close="close"
  >
    <template #title>
      <Row
        :gap="2"
        align="center"
      >
        <UiText
          mono
          weight="semibold"
          truncate
        >
          {{ name }}
        </UiText>
        <UiText
          v-if="caption"
          size="sm"
          tone="muted"
          truncate
        >
          {{ caption }}
        </UiText>
      </Row>
    </template>
    <template #head>
      <Row
        :gap="2"
        align="center"
      >
        <UiText
          v-if="sizeDisplay"
          size="xs"
          tone="muted"
        >
          {{ sizeDisplay }}
        </UiText>
        <template v-if="editing">
          <UiText
            v-if="saving"
            size="xs"
            tone="muted"
          >
            Saving…
          </UiText>
          <UiText
            v-else-if="savedAt && !dirty"
            size="xs"
            tone="success"
          >
            Saved
          </UiText>
          <UiButton
            variant="primary"
            size="sm"
            :disabled="!dirty || saving"
            title="Save (Ctrl+S)"
            @click="commit()"
          >
            Save
          </UiButton>
          <UiButton
            variant="secondary"
            size="sm"
            :disabled="saving"
            @click="stopEditing"
          >
            {{ dirty ? 'Discard' : 'Done' }}
          </UiButton>
        </template>
        <template v-else>
          <Row
            v-if="renderable && !loading && !error"
            :gap="1"
            role="group"
            aria-label="How to show the file"
          >
            <UiButton
              v-for="m in ['rendered', 'source']"
              :key="m"
              :variant="mode === m ? 'primary' : 'secondary'"
              size="sm"
              :aria-pressed="mode === m"
              @click="mode = m"
            >
              {{ m === 'rendered' ? 'Rendered' : 'Source' }}
            </UiButton>
          </Row>
          <UiButton
            v-if="isImage && scale !== 1"
            variant="secondary"
            size="sm"
            @click="resetZoom"
          >
            Reset zoom
          </UiButton>
          <UiButton
            v-if="canEdit"
            variant="secondary"
            size="sm"
            @click="edit"
          >
            <UiIcon
              name="edit"
              size="xs"
            />
            Edit
          </UiButton>
          <UiLink
            v-if="!error"
            :href="src"
            external
          >
            Open in a tab
          </UiLink>
        </template>
      </Row>
    </template>

    <UiBanner
      v-if="editing && (conflict || saveError)"
      color="error"
    >
      <Row
        v-if="conflict"
        :gap="2"
        align="center"
        wrap
      >
        <UiText size="sm">
          This file changed in the workspace after you opened it. Saving would replace what is there now.
        </UiText>
        <UiButton
          variant="secondary"
          size="sm"
          :disabled="saving"
          @click="commit(true)"
        >
          Save over it
        </UiButton>
        <UiButton
          variant="secondary"
          size="sm"
          :disabled="saving"
          @click="reload"
        >
          Drop my changes and reload
        </UiButton>
      </Row>
      <UiText
        v-else
        size="sm"
      >
        {{ saveError }}
      </UiText>
    </UiBanner>

    <Box
      fill
      scroll="both"
      :tone="!loading && !error && !isMedia ? 'surface' : 'sunk'"
    >
      <UiLoading
        v-if="loading"
        label="Loading"
      />
      <UiEmptyState
        v-else-if="error"
        :title="error"
      />
      <!-- A screenshot of a whole dashboard is opened to read one corner of it. See UiZoomStage. -->
      <UiZoomStage
        v-else-if="isImage"
        ref="zoom"
        @zoom="scale = $event"
      >
        <UiImage
          :src="objectUrl"
          :alt="name"
          fit="contain"
          radius="none"
          :draggable="false"
        />
      </UiZoomStage>
      <!-- The one player, as everywhere a recording plays. See VideoPlayer. -->
      <VideoPlayer
        v-else-if="isVideo"
        :src="objectUrl"
        autoplay
      />
      <UiMedia
        v-else-if="isAudio"
        kind="audio"
        :src="objectUrl"
        controls
      />
      <UiFrame
        v-else-if="isPdf"
        :src="objectUrl"
        title="PDF"
        fill
      />
      <UiEmptyState
        v-else-if="binary"
        icon="file"
        :title="`${ baseName } is not something that can be shown here${ sizeDisplay ? ' (' + sizeDisplay + ')' : '' }.`"
      >
        <UiLink
          :href="src"
          :download="baseName"
        >
          Download
        </UiLink>
      </UiEmptyState>
      <Box
        v-else-if="editing"
        fill
      >
        <CodeMirror
          :value="draft"
          :options="editorOptions"
          @onInput="draft = $event"
          @onReady="$event.focus()"
        />
      </Box>
      <Box
        v-else-if="showPage && kind === 'markdown'"
        pad="4"
        scroll="y"
        fill
      >
        <UiRichText :html="markdown" />
      </Box>
      <!--
        An agent's HTML, drawn but not run: the empty `sandbox` gives the frame an origin of
        its own with no scripts, no forms and no way to navigate this page.
      -->
      <UiFrame
        v-else-if="showPage"
        :srcdoc="text"
        sandbox=""
        :title="name"
        fill
      />
      <Box
        v-else
        pad="3"
        scroll="both"
        fill
      >
        <Row
          :gap="3"
          align="start"
        >
          <UiCode block>
            {{ lineNumbers }}
          </UiCode>
          <UiRichText
            :html="code"
            mono
          />
        </Row>
      </Box>
    </Box>
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </UiModal>
</template>
