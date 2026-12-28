<script>
// Access gate (multi-user Phase 5, design.md §6.5, F1.1, F1.3): shown when a signed-in Rancher user does not have
// Workbench access (or had their access removed). Polls GET /access/check at most every 30 seconds and opens
// Workbench automatically once access is granted.
import {
  Card, Row, Stack, UiHeading, UiLink, UiSkeleton, UiText,
} from '../ui';
import SetupAction from './setup/SetupAction.vue';
import { checkAccess } from '../api';

const POLL_MS = 30_000;
/** When a gate last asked, whichever it was: one that comes back up waits out the same 30 seconds and can't go round. */
let askedAt = 0;
const ORIGIN = () => (typeof window === 'undefined' ? '' : window.location.origin);

export default {
  name: 'AccessGate',

  components: {
    Card, Row, Stack, UiHeading, UiLink, UiSkeleton, UiText, SetupAction,
  },

  props: {
    /** True when the user previously had access and an administrator removed it (design.md §8.4). */
    removed: { type: Boolean, default: false },
    /** Optional Rancher group name currently configured for Workbench access. */
    groupName: { type: String, default: '' },
    /** True while the initial access check is still in flight. */
    checking: { type: Boolean, default: false },
    /** Disable live 30 s polling (for previews/tests). */
    noPoll: { type: Boolean, default: false },
  },

  emits: ['granted'],

  data() {
    return {
      copied:         false,
      liveRemoved:    this.removed,
      liveGroupName:  this.groupName,
      /** Who removed their access, and why, each '' when it is not known. */
      removedBy:      '',
      removedReason:  '',
      liveChecking:   this.checking,
      pollTimer:      null,
      copyTimer:      null,
    };
  },

  computed: {
    isRemoved() {
      return this.removed || this.liveRemoved;
    },

    group() {
      return this.groupName || this.liveGroupName;
    },

    heading() {
      return this.isRemoved ? 'Your access to Workbench was removed' : 'You don\'t have access to Workbench yet';
    },

    /** What the administrator who removed it was told this person sees; '' without a reason. */
    why() {
      return this.removedReason ? `${ this.removedBy || 'An administrator' } removed it: “${ this.removedReason }”` : '';
    },

    body() {
      if (this.isRemoved) {
        return 'Your workspaces, conversations and notes are kept as they were. An administrator can give you access again, and this page opens Workbench when they do.';
      }
      if (this.group) {
        return `An administrator of this Rancher turns Workbench on for each person, and everyone in ${ this.group } has it. This page opens Workbench once you have access.`;
      }

      return 'An administrator of this Rancher turns Workbench on for each person. This page opens Workbench once you have access.';
    },

    copiedNote() {
      const url = `${ ORIGIN() }/dashboard/dev`;

      if (this.isRemoved) {
        return `Could you give me back access to Workbench on ${ url }? An administrator can do it in Workbench under Settings → People.`;
      }
      if (this.group) {
        return `Could you add me to ${ this.group }, or give me access to Workbench on ${ url }? An administrator can do it in Workbench under Settings → People.`;
      }

      return `Could you give me access to Workbench on ${ url }? An administrator can do it in Workbench under Settings → People.`;
    },
  },

  mounted() {
    if (!this.noPoll) {
      if (Date.now() - askedAt >= POLL_MS) {
        // Which of its two headings is true is known with the answer, so neither is said before.
        this.liveChecking = true;
        this.pollOnce();
      }
      this.pollTimer = setInterval(() => this.pollOnce(), POLL_MS);
    }
  },

  beforeUnmount() {
    clearInterval(this.pollTimer);
    clearTimeout(this.copyTimer);
  },

  methods: {
    async pollOnce() {
      askedAt = Date.now();
      try {
        const res = await checkAccess();

        this.liveChecking = false;
        if (res.allowed) {
          // Its host takes it down; one that can't yet hears it again at the next look.
          this.$emit('granted');

          return;
        }
        // Neither when the person's record could not be read: what was said before stands.
        if (typeof res.removed === 'boolean') {
          this.liveRemoved = res.removed;
          this.removedBy = res.removedBy || '';
          this.removedReason = res.removedReason || '';
        }
        if (res.groupName) {
          this.liveGroupName = res.groupName;
        }
      } catch {
        this.liveChecking = false;
      }
    },

    async pick(id) {
      if (id === 'back') {
        window.location.assign(`${ ORIGIN() }/dashboard/home`);

        return;
      }
      if (id === 'copy') {
        try {
          await navigator.clipboard.writeText(this.copiedNote);
          this.copied = true;
          clearTimeout(this.copyTimer);
          this.copyTimer = setTimeout(() => {
            this.copied = false;
          }, 1500);
        } catch {
          this.copied = false;
        }
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="dev-access-gate"
    :data-state="liveChecking ? 'checking' : isRemoved ? 'removed' : 'no-access'"
  >
    <Row>
      <UiLink
        href="/dashboard/home"
        data-testid="dev-access-back"
      >
        Back to Rancher
      </UiLink>
    </Row>

    <Card
      v-if="liveChecking"
      pad="5"
      gap="3"
      tone="raised"
      data-testid="dev-access-checking"
    >
      <UiSkeleton width="65%" />
      <UiSkeleton width="90%" />
      <UiSkeleton
        size="control"
        width="16em"
      />
    </Card>

    <Card
      v-else
      pad="5"
      gap="3"
      tone="raised"
      data-testid="dev-no-access"
    >
      <UiHeading :level="2">
        {{ heading }}
      </UiHeading>
      <UiText
        v-if="why"
        as="p"
        data-testid="dev-access-why"
      >
        {{ why }}
      </UiText>
      <UiText
        as="p"
        tone="muted"
      >
        {{ body }}
      </UiText>
      <SetupAction
        :face="{ id: 'copy', label: 'Copy a note for your administrator' }"
        :menu="[{ id: 'back', label: 'Back to Rancher' }]"
        variant="secondary"
        :done="copied"
        done-label="Copied"
        about="Workbench on this Rancher"
        testid="dev-no-access-action"
        @pick="pick"
      />
    </Card>
  </Stack>
</template>
