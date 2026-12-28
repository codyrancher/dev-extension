<script setup lang="ts">
/**
 * The full view of a thumbnail.
 *
 * Media in a conversation or a note is small on purpose - it is evidence, not the point - so the
 * thumbnail has to open into something you can actually read: an image you can zoom into and drag
 * around, a video you can scrub. Everything the caller hands over is in here, so moving between
 * the three shots an agent attached does not mean closing one and finding the next.
 *
 * An image zooms and pans the way every picture in the product does: see UiZoomStage.
 *
 * **Two views, and the grid is the way in.** This opened on the first artifact with `‹ ›` under
 * it, which is a serial reader for a set: an agent attaches four or five things to one pull
 * request - two screenshots, a recording of the fix, a recording of the regression - and getting
 * to the last one meant loading and watching every one before it, with nothing but a file name
 * at the bottom to say which was which. So all of them are drawn at once as tiles, and the
 * single view is what a tile opens into. Everything that view could already do is unchanged;
 * what is new is that you can choose.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '../icons/AppIcon.vue';
import ArtifactThumb from '../pr/ArtifactThumb.vue';
import { highlight } from '../../highlight';
import { artifactLanguage } from '../../artifact-kind';
import IconButton from '../icons/IconButton.vue';
import { UiModal as DevModal } from '../../ui'; // ── workspace design ── the library's components from its index, never by file or from Rancher.
import VideoPlayer from '../VideoPlayer.vue';
import { firstFrame, still } from './media';
import type { MediaItem } from './media';
import '../hljs-theme.scss';
import {
  Box, Card, Grid, Row, Stack, UiChip, UiCode, UiText, UiZoomStage,
} from '../../ui';

const props = defineProps<{
  items: MediaItem[];
  start?: number;
  /** A test id for the dialog, and `<id>-close` for its close button. */
  testid?: string;
}>();
const emit = defineEmits<{ (e: 'close'): void }>();

/**
 * Which of the two views is up: all of them, or one of them.
 *
 * The grid is the default, with two exceptions, and both of them are the same rule - do not put
 * a choice in front of somebody who has already made it:
 *
 *   - one artifact is not a set. A grid of one is a thumbnail you have to click to see the
 *     thing you asked for, so it opens on the thing.
 *   - a caller that names a `start` has picked: it hands over the thumbnail somebody clicked,
 *     and the grid there would be one click back to where they already were.
 */
const grid = ref(props.items.length > 1 && props.start === undefined);

/**
 * Whether the one in view was opened from the grid.
 *
 * Escape goes back to the grid rather than out - a set you are picking through is two keys, not
 * two keys and a re-open - but only from a grid you were actually on. Opened on a comment's
 * thumbnail, Escape is the way back to the comment, and dropping somebody into a grid they
 * never saw is not a way out.
 */
const cameFromGrid = ref(false);

const at = ref(props.start ?? 0);
const item = computed(() => props.items[at.value]);

/** How far in the image is, for the header to say. UiZoomStage owns it; this is what it reported. */
const scale = ref(1);
const zoom = ref<InstanceType<typeof UiZoomStage>>();

/** What a tile says it is, exactly: a recording is never called an image. */
const KIND = { image: 'Image', video: 'Recording', text: 'Text' } as const;

/** A text file says what it is by its extension, which is more use than the word "Text". */
const TEXT_LABEL: Record<string, string> = {
  md: 'Markdown', markdown: 'Markdown', txt: 'Text', log: 'Log', json: 'JSON',
  yml: 'YAML', yaml: 'YAML', diff: 'Diff', patch: 'Patch', csv: 'CSV', tsv: 'TSV',
};

const extOf = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase();
const kindLabel = (shot: MediaItem) => (shot.kind === 'text' ? (TEXT_LABEL[extOf(shot.label)] || extOf(shot.label).toUpperCase() || 'Text') : KIND[shot.kind]);
const kindIcon = (kind: MediaItem['kind']) => (kind === 'video' ? 'play' : kind === 'text' ? 'document' : 'image');

/** The opened file, marked up in its own language. Empty while it is still being read. */
const bodyHtml = computed(() => (body.value ? highlight(body.value, artifactLanguage(item.value?.label || '')) : ''));

const reset = () => zoom.value?.reset();

function go(step: 1 | -1) {
  at.value = (at.value + step + props.items.length) % props.items.length;
}

/** A tile, opened. The stage is keyed by the one in view, so it opens fitted. */
function openOne(n: number) {
  at.value = n;
  cameFromGrid.value = true;
  grid.value = false;
}

const showAll = () => { grid.value = true; };

/* ── Reading one ──────────────────────────────────────────────────────────────────────────── */

/**
 * A text file is fetched when it is opened, and only then.
 *
 * Not on the tile: a directory of notes would be a request each on a page that may never open
 * any of them. Opened, it is the whole point of the file, so it is read in full and shown as
 * what it is - monospaced, scrolling, unwrapped - rather than handed to an `<img>`.
 */
const body = ref('');
const reading = ref(false);
const unreadable = ref('');
/** Which read is the newest: a slow one for a file already left fills nothing. */
let reads = 0;

async function readText() {
  const shot = item.value;
  const mine = ++reads;

  body.value = '';
  unreadable.value = '';
  reading.value = false;
  if (!shot || shot.kind !== 'text') {
    return;
  }
  reading.value = true;
  try {
    const response = await fetch(shot.src, { credentials: 'same-origin' });

    if (!response.ok) {
      throw new Error(`the file came back ${ response.status }`);
    }
    const text = await response.text();

    if (mine === reads) {
      body.value = text;
    }
  } catch (e) {
    if (mine === reads) {
      unreadable.value = (e as Error)?.message || String(e);
    }
  } finally {
    if (mine === reads) {
      reading.value = false;
    }
  }
}

watch(item, readText, { immediate: true });

/** How old it is: hours up to two days, then days. */
function when(iso: string) {
  const ms = Date.now() - Date.parse(iso || '');

  if (!Number.isFinite(ms)) {
    return '';
  }
  const hours = Math.round(ms / 3_600_000);

  return hours < 1 ? 'just now' : hours < 48 ? `${ hours }h` : `${ Math.round(hours / 24) }d`;
}

/** DevModal's close, with why: Escape steps back to the grid it came from, anything else leaves. */
function onClose(why?: string) {
  if (why === 'escape' && cameFromGrid.value && !grid.value) {
    showAll();
  } else {
    emit('close');
  }
}

function onKey(event: KeyboardEvent) {
  if (grid.value) {
    /*
     * The arrows and the zoom reset belong to the one in view, and on the grid there is no "one"
     * for them to mean anything about. The tiles are buttons, so Tab and Enter already walk them.
     */
    return;
  }
  // Up and Down scroll a text file, and a recording's own controls take every arrow.
  const across = item.value.kind === 'text' ? ['ArrowRight', 'ArrowLeft'] : ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'];

  if (props.items.length > 1 && across.includes(event.key) && !(event.target as Element)?.closest?.('video, input')) {
    event.preventDefault();
    go(event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1);
  }
  if (event.key === '0') {
    reset();
  }
}

// While this is open the arrow keys belong to the pictures.
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <!--
    DevModal at its `full` size: the whole window, frosted, no panel edge - the frame is what is
    being looked at. Its header carries the way back, the name and the zoom; the close is its own.
  -->
  <DevModal
    size="full"
    :title="grid ? 'Artifacts' : item.label"
    :testid="testid"
    @close="onClose"
  >
    <template #title>
      <!--
        The way back to the set, offered whenever there is a set - including when the viewer
        opened on one artifact from a comment, where "there are four of these" is news.
      -->
      <Row gap="2" align="center">
        <UiChip
          v-if="!grid && items.length > 1"
          size="sm"
          :title="`Back to all ${ items.length } artifacts`"
          @click="showAll"
        >
          <AppIcon name="grid" :size="13" />
          All {{ items.length }}
        </UiChip>

        <UiText size="lg" weight="semibold" truncate>{{ grid ? 'Artifacts' : item.label }}</UiText>
        <UiText v-if="grid" size="sm" tone="muted">{{ items.length }} attached</UiText>
        <UiText v-else-if="items.length > 1" size="sm" tone="muted">{{ at + 1 }} of {{ items.length }}</UiText>
      </Row>
    </template>

    <template
      v-if="!grid && item.kind === 'image'"
      #head
    >
      <Row gap="2" align="center">
        <IconButton name="minus" label="Zoom out" :size="32" @click="zoom?.zoomBy(1 / 1.4)" />
        <UiText size="sm" tone="muted">{{ Math.round(scale * 100) }}%</UiText>
        <IconButton name="plus" label="Zoom in" :size="32" @click="zoom?.zoomBy(1.4)" />
        <IconButton name="expand" label="Fit to the window" :size="32" @click="reset" />
      </Row>
    </template>

    <Box pad="4" fill>
      <Stack gap="3" fill>
        <!--
          All of them at once: the picker, and the view this opens on when it is handed a set.
          Nothing plays here - a tile is the frame the recording opens on: five players in a dialog
          is five things making noise about where you have not looked.
        -->
        <Box v-if="grid" fill scroll="y" pad="1" @click.self="emit('close')">
          <Grid min-col-width="220px" gap="4">
            <Card
              v-for="(shot, n) in items"
              :key="`${ shot.src }-${ n }`"
              as="button"
              type="button"
              interactive
              pad="2"
              gap="2"
              :title="shot.caption ? `${ shot.label } — ${ shot.caption }` : `Open ${ shot.label }`"
              @click="openOne(n)"
            >
              <Box tone="sunk" radius="xs">
                <component
                  :is="'video'"
                  v-if="shot.kind === 'video'"
                  :src="firstFrame(shot.src)"
                  preload="metadata"
                  muted
                  playsinline
                  @loadedmetadata="still"
                />
                <!--
                  A text file gets a picture of itself, the way it does in the workspace's artifacts.

                  It was a document glyph and an extension - because the browser cannot make a
                  thumbnail of a `.md` and an `<img>` pointed at one drew a broken image. But nothing
                  here had to: `ArtifactThumb` reads the first couple of kilobytes, puts them through
                  the same highlighter the diff uses, and renders markdown as the page it becomes. It
                  is lazy and it retries, which is the other half of why it exists. One component, two
                  views, rather than a glyph in this one.
                -->
                <ArtifactThumb
                  v-else-if="shot.kind === 'text'"
                  :url="shot.src"
                  :name="shot.label"
                />
                <component
                  :is="'img'"
                  v-else
                  :src="shot.src"
                  :alt="shot.caption || shot.label"
                  loading="lazy"
                />
              </Box>

              <!--
                The name, in full and on two lines if it needs them. Three near-identical screenshots
                of the same page is the normal case, so the file name is the whole difference between
                them and an ellipsis through the middle of it takes that away.
              -->
              <UiText size="sm" weight="semibold">{{ shot.label }}</UiText>
              <Row gap="1" align="center">
                <AppIcon :name="kindIcon(shot.kind)" :size="11" />
                <UiText size="xs" tone="muted">
                  <template v-if="shot.dir">{{ shot.dir }} · </template>{{ kindLabel(shot) }}<template v-if="when(shot.at)"> · {{ when(shot.at) }}</template>
                </UiText>
              </Row>
            </Card>
          </Grid>
        </Box>

        <!-- An image is a UiZoomStage, keyed by which one so each opens fitted. -->
        <UiZoomStage
          v-else-if="item.kind === 'image'"
          ref="zoom"
          :key="at"
          @zoom="scale = $event"
          @tap="emit('close')"
        >
          <component
            :is="'img'"
            :src="item.src"
            :alt="item.label"
            draggable="false"
          />
        </UiZoomStage>

        <Box
          v-else
          fill
          scroll="both"
          @click.self="emit('close')"
        >
          <!-- The file itself, read rather than looked at. -->
          <Box
            v-if="item.kind === 'text'"
            pad="4"
            tone="raised"
            bordered
            radius="xs"
            scroll="both"
            @click.stop
          >
            <UiText v-if="reading" as="p" size="sm" tone="muted">Reading…</UiText>
            <UiText v-else-if="unreadable" as="p" size="sm" tone="muted">This file could not be read: {{ unreadable }}</UiText>
            <!--
              The file in its language's colours, through the same highlighter as the diff and the
              thumbnails. It was a plain `<pre>`: correct, and no help at all on four hundred lines
              of someone's exploration script.

              `v-html` on `highlight()`'s output, which escapes what it is given before it marks it
              up - see highlight.ts - so this is the library's spans and nothing of the file's own.
            -->
            <UiCode v-else block>
              <!-- eslint-disable-next-line vue/no-v-html -- highlight() escapes input before marking up. -->
              <UiText mono v-html="bodyHtml" />
            </UiCode>
          </Box>

          <!-- The one player, as everywhere a recording plays. See VideoPlayer. -->
          <VideoPlayer
            v-else
            :src="item.src"
            autoplay
            loop
          />
        </Box>

        <Row gap="4" align="center" justify="center" @click.stop>
          <template v-if="grid">
            <UiText as="p" size="sm" tone="muted">Open one to read it full size, zoom into it or scrub it.</UiText>
          </template>
          <template v-else>
            <IconButton v-if="items.length > 1" name="chevron-left" label="Previous" :size="34" @click="go(-1)" />
            <UiText as="p" size="sm" tone="muted">{{ item.caption || item.label }}</UiText>
            <IconButton v-if="items.length > 1" name="chevron-right" label="Next" :size="34" @click="go(1)" />
          </template>
        </Row>
      </Stack>
    </Box>
  </DevModal>
</template>
