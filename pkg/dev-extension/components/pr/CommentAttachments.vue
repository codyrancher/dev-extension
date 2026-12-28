<script>
// Evidence attached to something waiting to be sent: the screenshot or the recording an agent
// produced while checking its own claim.
//
// The files live in the workspace and are served through the in-cluster API - they are not on
// GitHub or Jira until the thing they belong to is sent, and deliberately so.
//
// Two callers, and the difference between them is one line. A pending review comment's evidence
// is found from the PR number and the path (`artifactUrl`); a Jira proposal's arrives with the
// URL already on it, because the recommendation route resolves it against that bug's workspace.
// So an attachment may carry its own `url`, and `pr` is only needed by the half that does not.
import { artifactUrl } from '../../reviews';
import { devApiUrl } from '../../http';
import ArtifactViewer from './ArtifactViewer.vue';
import {
  Box,
  Row,
  Stack,
  UiButton,
  UiIcon,
  UiIconButton,
  UiImage,
  UiText,
} from '../../ui';

export default {
  name: 'CommentAttachments',

  components: {
    ArtifactViewer,
    Box,
    Row,
    Stack,
    UiButton,
    UiIcon,
    UiIconButton,
    UiImage,
    UiText,
  },

  emits: ['remove'],

  props: {
    /** The pull request, for evidence that is found from one. Not needed when `url` is carried. */
    pr: {
      type:    Number,
      default: 0,
    },
    attachments: {
      type:    Array,
      default: () => [],
    },
    /** For a comment that has not been submitted: what the agent attached is worth overriding. */
    removable: {
      type:    Boolean,
      default: false,
    },

    /**
     * What the trailing word on each row says will happen to it.
     *
     * A review comment's evidence is inlined or named when the review is submitted; a Jira
     * proposal's is uploaded to the ticket when Apply is pressed. Same rows, different promise,
     * and a row that made the wrong one would be the worst kind of wrong here.
     */
    hint: {
      type:    String,
      default: '',
    },
  },

  data() {
    return { open: null };
  },

  computed: {
    opened() {
      return this.attachments.find((a) => a.path === this.open) || null;
    },
  },

  methods: {
    /** Where the bytes are: the one the caller resolved, else the PR's artifact route. */
    url(a) {
      // A file picked from the workspace's own media arrives with the media route's whole
      // address; the recommendation route's arrive relative to dev-api.
      if (a.url) {
        return /\/proxy\//.test(a.url) ? a.url : devApiUrl(a.url);
      }

      return a.found && this.pr ? artifactUrl(this.pr, a.path) : '';
    },

    /** Whether there is anything to open. `found` is the PR side's word for it; a url is the other's. */
    there(a) {
      return !!this.url(a);
    },

    /** What this row says happens to it, from the caller, else the review's own wording. */
    says(a) {
      return this.hint || (a.kind === 'file' ? 'inlined on submit' : 'named on submit');
    },

    toggle(path) {
      this.open = this.open === path ? null : path;
    },

    remove(path) {
      if (this.open === path) {
        this.open = null;
      }
      this.$emit('remove', path);
    },
  },
};
</script>

<template>
  <Stack
    v-if="attachments.length"
    :gap="2"
  >
    <Row
      v-for="a in attachments"
      :key="a.path"
      :gap="3"
      align="center"
      wrap
    >
      <UiButton
        variant="tertiary"
        size="small"
        :title="a.path"
        :aria-label="`${ a.kind === 'video' ? 'Play' : 'Open' } ${ a.name }`"
        :disabled="!there(a)"
        @click="toggle(a.path)"
      >
        <UiImage
          v-if="a.kind === 'image' && there(a)"
          :src="url(a)"
          :alt="a.name"
          fit="cover"
          width="56px"
          height="34px"
          radius="xs"
          loading="lazy"
        />
        <UiIcon
          v-else
          :name="a.kind === 'video' ? 'icon-play' : 'icon-file'"
          size="sm"
        />
      </UiButton>
      <!--
        The name and caption as text beside the thumbnail, which is the press: inside a button they
        could not be narrower than themselves, and a long file name ran out of the comment on a phone.
        A Box because it may shrink in the row (Stack may not), so the name is cut short instead.
      -->
      <Box>
        <Stack :gap="1">
          <UiText
            mono
            truncate
            :title="a.name"
          >
            {{ a.name }}
          </UiText>
          <UiText
            v-if="a.caption"
            size="xs"
            tone="muted"
          >
            {{ a.caption }}
          </UiText>
          <UiText
            v-if="!there(a) && a.found !== null"
            size="xs"
            tone="error"
          >
            not found in the workspace
          </UiText>
        </Stack>
      </Box>
      <UiText
        size="xs"
        tone="muted"
      >
        {{ says(a) }}
      </UiText>
      <UiIconButton
        v-if="removable"
        icon="icon-close"
        size="sm"
        aria-label="Remove attachment"
        title="Remove this attachment (the file stays in the workspace)"
        @click.stop="remove(a.path)"
      />
    </Row>

    <!-- Opened over the page, in the viewer the agents' terminals use for a clicked path. -->
    <ArtifactViewer
      v-if="opened"
      :src="url(opened)"
      :name="opened.name"
      :caption="opened.caption || ''"
      @close="open = null"
    />
  </Stack>
</template>
