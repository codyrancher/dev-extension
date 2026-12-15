// The workspace image: the pinned node:24 base plus one layer of the tools a workspace's commands reach for, so a
// workspace pod no longer installs them as root when it boots (multi-user P1.12a, phase1-plan-rev1.md Edit 10). With
// tmux and kubectl already in the image, seed/terminal-tools.sh's `have_tools` finds nothing to install and never
// reaches its root-only paths, which is what lets the pods run as uid 1000 in P1.12b without that file changing.
//
// scripts/workspace-image.sh builds the layer from this description, and workspaceImageHash() names the result, so the
// same description always means the same tools at the same paths and modes. Not the same bytes: Debian's packages come
// at the mirror's current versions (only gh, kubectl and the base are pinned by digest), so two builds of one hash can
// differ by Debian's security updates. Plain module, no node: imports: the page renders the workspace template with
// WORKSPACE_IMAGE_* (P1.12b), and dev-api's release runner asks whether an image exists for the hash.

/**
 * The base, by digest: the release runner's own node image (dev-api/release-runner.mjs, RELEASE_RUNNER_IMAGES.node),
 * which has run every release build since Phase 5b. Copied rather than imported, because dev-api's modules do not
 * load in the page; tests/multiuser-p1-workspace-image.test.mjs holds the two equal.
 */
export const WORKSPACE_IMAGE_BASE = 'node:24.21.0-bookworm@sha256:64af3819f9275802414d7cdc38c27e9d82bd564dec4d4da87d008255d36c63b4';

/** The node version and Debian release the base is, which the build checks it is running in. */
export const WORKSPACE_IMAGE_BASE_NODE = 'v24.21.0';
export const WORKSPACE_IMAGE_BASE_DEBIAN = 'bookworm';

/**
 * Debian packages the layer adds: lte.ts's TOOLBELT, which workspace pods install at boot today (the test holds the
 * two lists equal until P1.12b removes that boot step), and tmux, which terminal-tools.sh installs today.
 */
export const WORKSPACE_IMAGE_PACKAGES = ['ffmpeg', 'jq', 'lsof', 'iproute2', 'imagemagick', 'ripgrep', 'unzip', 'zip', 'less', 'file', 'tmux'];

/**
 * gh, from GitHub's own apt repository because Debian's is years behind and the skills use subcommands it lacks. That
 * repository's index lists only its newest version and its pool keeps a few releases back, so the pinned .deb is
 * fetched from the pool by name and checked by its sha256 (the index's own figure) rather than installed as `gh=<v>`,
 * which would stop resolving on GitHub's next release. A pin that falls out of the pool fails the build loudly.
 */
export const WORKSPACE_IMAGE_GH = {
  version: '2.106.1',
  url:     'https://cli.github.com/packages/pool/main/g/gh/gh_2.106.1_amd64.deb',
  sha256:  'a59bff59fb9652db1047e4574d0cdfb8be907fbc46921edea60555b3a43abcf8',
  path:    '/usr/bin/gh',
};

/** kubectl at the version terminal-tools.sh pins, checked by the sha256 Kubernetes publishes beside it. */
export const WORKSPACE_IMAGE_KUBECTL = {
  version: 'v1.36.1',
  url:     'https://dl.k8s.io/release/v1.36.1/bin/linux/amd64/kubectl',
  sha256:  '629d3f410e09bf49b64ae7079f7f0bda1191efed311f7d37fdbab0ad5b0ec2b7',
  path:    '/usr/local/bin/kubectl',
};

/**
 * gh, kubectl, git and python3 hold credentials while they run. Execute-only, root-owned binaries make the kernel mark
 * their processes non-dumpable, so another process of the same uid cannot read their memory, environment or open
 * files (decision 9, spec S20).
 */
export const WORKSPACE_IMAGE_SECRET_BINARY_MODE = '0711';

/**
 * git's binaries in the base, which the layer makes root:root 0711 like gh and kubectl. Debian ships three real files:
 * git itself, its copy in git-core (the git-credential-store and -cache symlinks point at it), and git-remote-http,
 * which -https points at and which is the process that sends the token on a push or fetch. A symlink takes its
 * target's mode, so the three cover every name git runs a credential under.
 */
export const WORKSPACE_IMAGE_GIT_PATHS = ['/usr/bin/git', '/usr/lib/git-core/git', '/usr/lib/git-core/git-remote-http'];

/**
 * python3, which the proof broker and the credential helpers run under: its real binary root:root 0711 too, so they
 * are non-dumpable from exec rather than from their own prctl a few milliseconds later (a script's process takes the
 * interpreter's dumpability). `name` stays the symlink everything calls; `path` is the file it points at in the base.
 * Nothing in a workspace pod reads the binary: Python finds its prefix by path, not by reading itself, and no skill or
 * start script makes a venv (the base has no ensurepip, and a venv on Linux symlinks the interpreter by default).
 */
export const WORKSPACE_IMAGE_PYTHON = { name: '/usr/bin/python3', path: '/usr/bin/python3.11' };

/** What the base must already carry: the credential broker (seed/dev-proof) is python3. */
export const WORKSPACE_IMAGE_ASSERTED = ['python3'];

/** crane, which appends the layer to the base without a container runtime, pinned by its release archive's sha256. */
export const WORKSPACE_IMAGE_CRANE = {
  version: 'v0.22.1',
  url:     'https://github.com/google/go-containerregistry/releases/download/v0.22.1/go-containerregistry_Linux_x86_64.tar.gz',
  sha256:  '0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0',
};

/** The platform the layer is built for and appended to; the base's digest is a multi-platform index. */
export const WORKSPACE_IMAGE_PLATFORM = 'linux/amd64';

/**
 * The image workspace pods run, by digest, or '' when this release names none. The release Job rewrites this one line
 * after the image Job has pushed or found the image (dev-api/release-runner.mjs, decision 8 a), and the test site
 * rewrites it to the image it imported (scripts/test-site.sh --use-image). While it is '', lte.ts and apps.ts render
 * the workspace as before: root, the whole trees root mounted, and the toolbelt installed at boot. Once it names an
 * image, they render the uid 1000 pod on per-tree mounts (P1.9b with P1.12b), so each workspace pod restarts once.
 */
export const WORKSPACE_IMAGE_RELEASED = '';

/** The name an image built for a node's own containerd (the test site, decision 8 b) carries, tagged by its hash. */
export const WORKSPACE_IMAGE_LOCAL_NAME = 'dev-extension.local/workspace';

/** Everything that decides the layer's bytes, in a fixed order. */
export function workspaceImageSpec() {
  return {
    base:     WORKSPACE_IMAGE_BASE,
    platform: WORKSPACE_IMAGE_PLATFORM,
    packages: [...WORKSPACE_IMAGE_PACKAGES],
    gh:       { ...WORKSPACE_IMAGE_GH },
    kubectl:  { ...WORKSPACE_IMAGE_KUBECTL },
    git:      [...WORKSPACE_IMAGE_GIT_PATHS],
    python:   { ...WORKSPACE_IMAGE_PYTHON },
    mode:     WORKSPACE_IMAGE_SECRET_BINARY_MODE,
    asserted: [...WORKSPACE_IMAGE_ASSERTED],
  };
}

function workspaceImageHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The image's name for a spec: sha256 over its JSON, hex. Web Crypto, so the page and node compute the same thing;
 * crane is left out on purpose, since which tool appends the layer does not change what the layer is.
 */
export async function workspaceImageHash(spec = workspaceImageSpec()) {
  const bytes = new TextEncoder().encode(JSON.stringify(spec));

  return workspaceImageHex(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

/** The local tag for a hash: the first 16 hex digits, enough to tell builds apart and short enough to read. */
export function workspaceImageLocalRef(hash) {
  return `${ WORKSPACE_IMAGE_LOCAL_NAME }:${ String(hash).slice(0, 16) }`;
}
