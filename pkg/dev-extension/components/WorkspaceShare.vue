<script>
// The Share tab: a static build of this workspace's branch, on a link a reviewer can open.
//
// Two kinds of build, one mechanism (previews.ts, and the dashboard-preview App in apps.ts):
// the dashboard itself, served under /dashboard/ with the API proxied to a Rancher of your
// choosing, and its Storybook, a plain static site. Each is its own Installation, named for
// this workspace, listed in the sidebar under "Other apps", with a NodePort of its own. What a
// reviewer needs is the link and, for the dashboard, an account on that Rancher; nothing of
// the workspace's own tools is exposed, which is the point of keeping them apart.
import AsyncButton from '@shell/components/AsyncButton';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import {
  Box, Grid, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiCode, UiFacts, UiIcon, UiInput, UiLink, UiText,
} from '../ui';
import {
  previewState, removePreview, shareWorkspace, previewBase, retargetPreview, rebuildPreview, pickShareHost, LOCAL_HOST
} from '../previews';
import { buildShare, shareStatus, workspaceBranches } from '../workspace-tools';
import { everyWhileShown } from '../read-pacing.mjs';
import { talksToDefault, defaultRancher, listRanchers } from '../ranchers';
import { workspaceRepo } from '../workspace-status';
import { DEFAULT_REPO } from '../reviews';
import { ask } from '../connect';

const REFRESH_MS = 8000;

const KINDS = [
  { kind: 'dashboard', title: 'Rancher dashboard', needsRancher: true },
  { kind: 'storybook', title: 'Storybook', needsRancher: false },
];

export default {
  name: 'WorkspaceShare',

  components: {
    AsyncButton, Box, Grid, LabeledSelect, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiCode, UiFacts, UiIcon, UiInput, UiLink, UiText,
  },

  props: {
    workspace: { type: Object, required: true },
    pr:        { type: Number, default: 0 },
  },

  async fetch() {
    await this.resolve();
    await this.refresh();
  },

  data() {
    return {
      KINDS,
      repo:      DEFAULT_REPO,
      number:    0,
      ref:       '',
      sha:       '',
      /** Every local branch of the checkout, with its head; the current one first. */
      branches:  [],
      /** Per kind: the branch picked to build, when not the one the checkout is on. */
      picked:    {},
      states:    {},
      builds:    {},
      rancher:   window.location.origin,
      /** The Ranchers the sidebar lists, for the picker; only those with an address. */
      ranchers:  [],
      /** Per kind: a picker on "Another Rancher", with the address typed so far. */
      other:     {},
      custom:    '',
      /** Where builds are hosted: the starred Rancher's cluster when that is a public one, else here. Not asked; decided. */
      hostOn:    'local',
      /** The link copied a moment ago, for its button to say so. */
      copiedUrl: '',
      error:     '',
      notice:    '',
    };
  },

  mounted() {
    // Each beat is an exec for the status files, so it rests while the page is hidden.
    this.stopBeat = everyWhileShown(() => this.refresh(), REFRESH_MS);
  },

  beforeUnmount() {
    this.stopBeat?.();
  },

  methods: {
    /** Which repository, and what the checkout is on: its branch and head, read from the workspace. */
    async resolve() {
      this.repo = await workspaceRepo(this.$store, this.workspace);
      this.number = this.pr || 0;
      // The starred Rancher (the sidebar's Ranchers list), else the one this page is on.
      this.rancher = await talksToDefault(this.$store);
      this.ranchers = (await listRanchers(this.$store).catch(() => [])).filter((r) => r.url);
      // Hosted on a Rancher of the sidebar's whenever there is one up: a link on the open
      // internet is what a share is for, and that is where one can be. This cluster only serves
      // through its own proxy, which asks a reviewer for a login they do not have.
      // From the list this page already has, so the address it hosts on is the address it
      // shows: a second listing can answer differently while a cluster is slow.
      const host = pickShareHost(this.ranchers, await defaultRancher().catch(() => ''));
      const hosting = this.ranchers.find((rancher) => rancher.clusterId === host.id);

      this.hostOn = host.id;
      // And it talks to the Rancher it is served from, for the same reason: a build on a public
      // name pointed at this one asks its reviewer for an account here the moment it loads.
      if (hosting?.url) {
        this.rancher = hosting.url;
      }
      await this.readBranch();
    },

    async readBranch() {
      const { branch, sha, branches } = await workspaceBranches(this.workspace.name).catch(() => ({ branch: '', sha: '', branches: [] }));

      this.ref = branch;
      this.sha = sha;
      this.branches = branches;
    },

    // ── Branches ──

    /** The branch a kind builds: the one picked, else the one it was built from, else the checkout's. */
    branchFor(kind) {
      return this.picked[kind] || this.buildOf(kind)?.branch || this.stateOf(kind)?.ref || this.ref;
    },

    /** The picker's rows: the checkout's branches, plus the built one when it is gone. */
    branchOptions(kind) {
      const rows = this.branches.map((b) => b.name);
      const built = this.branchFor(kind);

      if (built && !rows.includes(built)) {
        rows.unshift(built);
      }

      return rows;
    },

    headOf(name) {
      return (this.branches.find((b) => b.name === name) || {}).sha || '';
    },

    /** A served build behind its branch: the head moved since it was built. */
    stale(kind) {
      const build = this.buildOf(kind);

      if (!build || build.state !== 'ok' || !build.sha) {
        return null;
      }
      const head = this.headOf(build.branch);

      return head && head !== build.sha ? { built: build.sha, head } : null;
    },

    /** A branch picked: remembered for the next build, and built now when something is served. */
    async pickBranch(kind, name) {
      this.picked = { ...this.picked, [kind]: name };
      if (this.stateOf(kind)?.exists) {
        await this.rebuild(kind, () => {});
      }
    },

    async refresh() {
      try {
        const states = {};

        for (const { kind } of KINDS) {
          states[kind] = await previewState(this.$store, this.workspace.name, this.workspace.cluster, kind);
        }
        this.states = states;
        this.builds = await shareStatus(this.workspace.name).catch(() => ({}));
        await this.readBranch();
      } catch (e) {
        this.error = e.message || String(e);
      }
    },

    buildOf(kind) {
      return this.builds[kind] || null;
    },

    when(iso) {
      if (!iso) {
        return '';
      }
      const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));

      return seconds < 60 ? `${ seconds }s ago` : seconds < 3600 ? `${ Math.round(seconds / 60) }m ago` : `${ Math.round(seconds / 3600) }h ago`;
    },

    stateOf(kind) {
      return this.states[kind] || null;
    },

    tone(state) {
      return state === 'serving' ? 'serving' : ['failed', 'stopped'].includes(state) ? 'failed' : 'building';
    },

    async deploy(kind, done) {
      this.error = '';

      try {
        await shareWorkspace(this.$store, this.workspace.name, kind, this.rancher.trim().replace(/\/$/, '') || await talksToDefault(this.$store), this.workspace.cluster, this.hostFor(this.hostOn), this.branchFor(kind));
        this.notice = `Building ${ this.branchFor(kind) || 'the checkout' }; the link appears here when it is served.`;
        await this.refresh();
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /** Build again, from the checkout as it is now. The link keeps serving the last build until this one is done. */
    async rebuild(kind, done) {
      try {
        const state = this.stateOf(kind);
        const remote = !!state?.host;
        const result = await buildShare(this.workspace.name, kind, remote ? (kind === 'storybook' ? '/' : '/dashboard/') : previewBase(this.workspace.name, this.workspace.cluster, kind), this.branchFor(kind));

        if (remote && result !== 'already-building') {
          // The preview fetches the build when its pod starts; see it through once the build is done.
          this.refetchWhenBuilt(kind, state.hostedOn);
        }

        this.notice = result === 'already-building' ? 'A build is already running; wait for it.' : `Building ${ this.branchFor(kind) || 'the checkout' }.`;
        await this.refresh();
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /** After a rebuild for a public name: restart the preview's pod once the workspace's build is done, so it fetches the new one. */
    refetchWhenBuilt(kind, hostedOn) {
      const started = Date.now();
      const tick = async() => {
        const build = (await shareStatus(this.workspace.name).catch(() => ({})))[kind];

        if (build && build.state === 'ok') {
          await rebuildPreview(this.workspace.name, hostedOn, kind).catch(() => {});
          this.notice = 'Rebuilt; the public link picks it up in a moment.';
        } else if (build && build.state !== 'failed' && Date.now() - started < 30 * 60000) {
          setTimeout(tick, 15000);
        }
      };

      setTimeout(tick, 15000);
    },

    async remove(kind, done) {
      try {
        await removePreview(this.$store, this.workspace.name, kind);
        await this.refresh();
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    // ── Where a build is hosted ──

    /** This cluster, and every Rancher of the sidebar's that is up: those have a public name to serve on. */
    hostOptions() {
      return [
        ...this.ranchers.filter((r) => r.kind === 'instance' && r.phase === 'ready' && r.clusterId).map((r) => ({ id: r.clusterId, label: `${ r.name } · public link, no login` })),
        { id: 'local', label: 'This cluster · link needs a login here' },
      ];
    },

    /** Whether the next build would move a share that is already up: it is served somewhere else. */
    movesOnBuild(kind) {
      const state = this.stateOf(kind);

      if (!state?.exists) {
        return false;
      }

      return (state.hostedOn || 'local') !== this.hostOn;
    },

    hostFor(id) {
      if (!id || id === 'local') {
        return LOCAL_HOST;
      }
      const rancher = this.ranchers.find((r) => r.clusterId === id);

      // Not silently this cluster: a share built for the proxy when a public name was asked for
      // is a link that cannot be shared, and nothing on screen would say why.
      if (!rancher?.nodeIp) {
        throw new Error('That Rancher has no address yet - it is still coming up, or its cluster did not answer. Try again in a moment.');
      }

      return { id, fleet: rancher.name, ip: rancher.nodeIp };
    },

    hostLabel(id) {
      return (this.hostOptions().find((h) => h.id === id) || {}).label || (id === 'local' || !id ? 'This cluster' : id);
    },

    // ── Which Rancher a dashboard build talks to ──

    /** The address a kind talks to now: the served one's, else what the next build will use. */
    currentRancher(kind) {
      const state = this.stateOf(kind);

      return (state?.exists ? state.rancherUrl : this.rancher) || '';
    },

    /** The picker's rows: the listed Ranchers, plus the current address when it is none of them. */
    rancherOptions(kind) {
      const current = this.currentRancher(kind);
      const rows = this.ranchers.map((r) => ({ url: r.url, label: `${ r.name } · ${ this.host(r.url) }` }));

      if (current && !rows.some((r) => r.url === current)) {
        rows.unshift({ url: current, label: this.host(current) });
      }

      return rows;
    },

    /** green when the link has a real certificate, grey while it is being got, none otherwise. */
    certTone(state) {
      if (state.cert?.state === 'ok') {
        return 'ok';
      }

      return state.certRefusal ? 'none' : 'waiting';
    },

    certLabel(state) {
      return { ok: 'certificate', waiting: 'getting a certificate', none: 'self-signed' }[this.certTone(state)];
    },

    certTitle(state) {
      if (state.cert?.state === 'ok') {
        return state.cert.expires ? `A Let's Encrypt certificate for this name, until ${ state.cert.expires }.` : 'A Let\'s Encrypt certificate for this name.';
      }

      return state.certRefusal || 'The share is asking Let\'s Encrypt for a certificate; until it has one the ingress controller answers with its own.';
    },

    async askCertEmail() {
      if (await ask('cert-email')) {
        await this.refresh();
      }
    },

    host(url) {
      try {
        return new URL(url).host;
      } catch {
        return url;
      }
    },

    /** A pick: the served build is pointed there now; an unshared one remembers it for the build. */
    async pick(kind, value) {
      if (value === '__other') {
        this.custom = this.currentRancher(kind);
        this.other = { ...this.other, [kind]: true };

        return;
      }
      this.other = { ...this.other, [kind]: false };
      await this.retarget(kind, value);
    },

    async useCustom(kind) {
      const url = this.custom.trim().replace(/\/$/, '');

      if (!/^https?:\/\//.test(url)) {
        this.error = 'A Rancher is an https:// address.';

        return;
      }
      this.other = { ...this.other, [kind]: false };
      await this.retarget(kind, url);
    },

    async retarget(kind, url) {
      this.error = '';
      if (!this.stateOf(kind)?.exists) {
        this.rancher = url;

        return;
      }
      try {
        await retargetPreview(this.$store, this.workspace.name, kind, url);
        this.notice = `Now talking to ${ this.host(url) }; the link is back in a moment while nginx restarts.`;
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
      }
    },

    /** The button says it happened: "Copied" for a moment, where "Copy link" was. */
    async copy(url) {
      try {
        await navigator.clipboard.writeText(url);
        this.copiedUrl = url;
        setTimeout(() => {
          if (this.copiedUrl === url) {
            this.copiedUrl = '';
          }
        }, 1500);
      } catch {
        this.notice = url;
      }
    },

    badgeTone(state) {
      const t = this.tone(state);

      return t === 'serving' ? 'done' : t === 'failed' ? 'error' : 'attention';
    },

    certBadgeTone(state) {
      const t = this.certTone(state);

      return t === 'ok' ? 'done' : t === 'waiting' ? 'attention' : 'muted';
    },

    branchSelectOptions(kind) {
      return this.branchOptions(kind).map((name) => ({
        label: `${ name }${ name === this.ref ? ' (checked out)' : '' }`,
        value: name,
      }));
    },

    hostSelectOptions() {
      return this.hostOptions().map((h) => ({ label: h.label, value: h.id }));
    },

    rancherSelectOptions(kind) {
      return [
        ...this.rancherOptions(kind).map((r) => ({ label: r.label, value: r.url })),
        { label: 'Another Rancher…', value: '__other' },
      ];
    },

    factRowsFor(k) {
      const rows = [{ k: 'Branch', v: this.branchFor(k.kind) }];

      if (this.buildOf(k.kind) && this.buildOf(k.kind).state !== 'none') {
        rows.push({ k: 'Build', v: this.buildOf(k.kind).state });
      }
      rows.push({
        k: 'Served on', slot: 'servedOn', v: this.hostOn
      });
      if (this.stateOf(k.kind) && this.stateOf(k.kind).exists) {
        rows.push({ k: 'Link', v: this.stateOf(k.kind).url || '' });
      }
      if (k.needsRancher) {
        rows.push({
          k: 'Talks to', slot: 'talksTo', v: this.currentRancher(k.kind)
        });
      }

      return rows;
    },
  },
};
</script>

<template>
  <Box
    pad="5"
    scroll="y"
  >
    <Stack gap="4">
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
      <!-- What the last press set going, in place as a line rather than an info banner (the notification rules). -->
      <UiText
        v-if="notice"
        size="sm"
        tone="muted"
        role="status"
        data-testid="share-notice"
      >
        {{ notice }}
      </UiText>

      <Grid
        min-col-width="340px"
        gap="5"
        align="start"
      >
        <Section
          v-for="k in KINDS"
          :key="k.kind"
          boxed
          :title="k.title"
          :data-testid="`share-${ k.kind }`"
        >
          <template #actions>
            <UiBadge
              v-if="stateOf(k.kind) && stateOf(k.kind).exists"
              :tone="badgeTone(stateOf(k.kind).state)"
            >
              {{ stateOf(k.kind).state }}
            </UiBadge>
          </template>

          <Stack gap="3">
            <UiFacts :rows="factRowsFor(k)">
              <template #[`value:Branch`]>
                <Row
                  gap="2"
                  align="center"
                  wrap
                >
                  <LabeledSelect
                    :value="branchFor(k.kind)"
                    :options="branchSelectOptions(k.kind)"
                    aria-label="Branch to build"
                    :data-testid="`share-branch-${ k.kind }`"
                    @update:value="(v) => pickBranch(k.kind, v)"
                  />
                  <UiText
                    v-if="branchFor(k.kind) !== ref"
                    size="sm"
                    tone="muted"
                  >
                    built from a worktree; the checkout stays as it is
                  </UiText>
                </Row>
              </template>

              <template #[`value:Build`]>
                <Row
                  gap="1"
                  align="center"
                  wrap
                >
                  <UiIcon
                    v-if="buildOf(k.kind).state === 'building'"
                    name="icon-spinner"
                    spin
                    size="xs"
                  />
                  <UiText
                    size="sm"
                    :tone="buildOf(k.kind).state === 'failed' ? 'error' : buildOf(k.kind).state === 'ok' ? 'done' : 'default'"
                  >
                    <template v-if="buildOf(k.kind).state === 'building'">Building</template>
                    <template v-else-if="buildOf(k.kind).state === 'ok'">Built</template>
                    <template v-else-if="buildOf(k.kind).state === 'stopped'">Stopped before it finished - the workspace restarted, or the build was killed</template>
                    <template v-else>Failed</template>
                  </UiText>
                  <template v-if="buildOf(k.kind).sha">
                    <UiText size="sm">at</UiText>
                    <UiCode>{{ buildOf(k.kind).sha }}</UiCode>
                  </template>
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    · {{ when(buildOf(k.kind).at) }}
                  </UiText>
                  <UiBadge
                    v-if="stale(k.kind)"
                    tone="attention"
                    size="xs"
                    :title="`Built at ${ stale(k.kind).built }; ${ buildOf(k.kind).branch } is now at ${ stale(k.kind).head }`"
                    :data-testid="`share-stale-${ k.kind }`"
                  >
                    stale · branch is at {{ stale(k.kind).head }}
                  </UiBadge>
                </Row>
              </template>

              <template #value:servedOn>
                <Row
                  gap="2"
                  align="center"
                  wrap
                >
                  <LabeledSelect
                    :value="hostOn"
                    :options="hostSelectOptions()"
                    aria-label="Where the share is served"
                    :data-testid="`share-host-${ k.kind }`"
                    @update:value="(v) => (hostOn = v)"
                  />
                  <UiText
                    v-if="movesOnBuild(k.kind)"
                    size="sm"
                    tone="muted"
                  >
                    {{ hostOn === 'local' ? 'building moves it here' : `building moves it to ${ hostLabel(hostOn) }` }}
                  </UiText>
                </Row>
              </template>

              <template #[`value:Link`]>
                <Stack gap="2">
                  <UiText
                    v-if="stateOf(k.kind).state !== 'serving'"
                    as="p"
                    size="sm"
                    tone="muted"
                  >
                    {{ stateOf(k.kind).detail }}
                  </UiText>
                  <Row
                    v-if="stateOf(k.kind).url && stateOf(k.kind).state === 'serving'"
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiLink
                      :href="stateOf(k.kind).url"
                      external
                    >
                      <UiText
                        weight="semibold"
                        tone="accent"
                      >
                        {{ stateOf(k.kind).url }}
                      </UiText>
                    </UiLink>
                    <UiButton
                      variant="tertiary"
                      size="small"
                      :left-icon="copiedUrl === stateOf(k.kind).url ? 'icon-checkmark' : 'icon-copy'"
                      @click="copy(stateOf(k.kind).url)"
                    >
                      {{ copiedUrl === stateOf(k.kind).url ? 'Copied' : 'Copy link' }}
                    </UiButton>
                    <UiText
                      size="sm"
                      tone="muted"
                    >
                      {{ stateOf(k.kind).host ? 'public' : 'needs a login here' }}
                    </UiText>
                    <UiBadge
                      v-if="stateOf(k.kind).host"
                      :tone="certBadgeTone(stateOf(k.kind))"
                      size="xs"
                      :title="certTitle(stateOf(k.kind))"
                    >
                      {{ certLabel(stateOf(k.kind)) }}
                    </UiBadge>
                    <UiButton
                      v-if="stateOf(k.kind).host && stateOf(k.kind).certRefusal && /Let's Encrypt account email/.test(stateOf(k.kind).certRefusal)"
                      variant="tertiary"
                      size="small"
                      @click="askCertEmail"
                    >
                      Set certificate email
                    </UiButton>
                  </Row>
                  <Row
                    v-if="stateOf(k.kind).direct && stateOf(k.kind).state === 'serving'"
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiText
                      size="sm"
                      tone="muted"
                    >
                      Direct, no login:
                    </UiText>
                    <UiLink
                      :href="stateOf(k.kind).direct"
                      external
                    >
                      <UiText
                        size="sm"
                        tone="accent"
                      >
                        {{ stateOf(k.kind).direct }}
                      </UiText>
                    </UiLink>
                    <UiButton
                      variant="tertiary"
                      size="small"
                      :left-icon="copiedUrl === stateOf(k.kind).direct ? 'icon-checkmark' : 'icon-copy'"
                      @click="copy(stateOf(k.kind).direct)"
                    >
                      {{ copiedUrl === stateOf(k.kind).direct ? 'Copied' : 'Copy link' }}
                    </UiButton>
                  </Row>
                </Stack>
              </template>

              <template #value:talksTo>
                <Row
                  gap="2"
                  align="center"
                  wrap
                >
                  <LabeledSelect
                    :value="other[k.kind] ? '__other' : currentRancher(k.kind)"
                    :options="rancherSelectOptions(k.kind)"
                    aria-label="Rancher the build talks to"
                    @update:value="(v) => pick(k.kind, v)"
                  />
                  <template v-if="other[k.kind]">
                    <UiInput
                      v-model="custom"
                      placeholder="https://rancher.example.com"
                      aria-label="Address of the Rancher"
                      @keydown.enter.prevent="useCustom(k.kind)"
                    />
                    <UiButton
                      variant="secondary"
                      size="small"
                      @click="useCustom(k.kind)"
                    >
                      Use
                    </UiButton>
                  </template>
                </Row>
              </template>
            </UiFacts>

            <UiCode
              v-if="buildOf(k.kind) && ['failed', 'stopped'].includes(buildOf(k.kind).state) && buildOf(k.kind).log"
              block
            >
              {{ buildOf(k.kind).log }}
            </UiCode>

            <Row
              gap="3"
              wrap
            >
              <template v-if="stateOf(k.kind) && stateOf(k.kind).exists">
                <AsyncButton
                  mode="apply"
                  :action-label="stale(k.kind) ? 'Rebuild (stale)' : 'Rebuild'"
                  waiting-label="Starting"
                  success-label="Building"
                  size="sm"
                  @click="(done) => rebuild(k.kind, done)"
                />
                <AsyncButton
                  mode="delete"
                  action-label="Remove"
                  waiting-label="Removing"
                  success-label="Removed"
                  size="sm"
                  @click="(done) => remove(k.kind, done)"
                />
              </template>
              <AsyncButton
                v-else
                mode="apply"
                :action-label="`Build and share ${ k.kind === 'storybook' ? 'Storybook' : 'the dashboard' }`"
                waiting-label="Deploying"
                success-label="Deploying"
                size="sm"
                :disabled="k.needsRancher && !rancher.trim()"
                @click="(done) => deploy(k.kind, done)"
              />
            </Row>
          </Stack>
        </Section>
      </Grid>
    </Stack>
  </Box>
</template>
