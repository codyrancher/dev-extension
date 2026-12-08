#!/bin/bash
# Build the workspace image (multi-user P1.12a): the pinned node:24 base plus one layer holding the tools that
# pkg/dev-extension/workspace-image.mjs lists, so workspace pods stop installing them as root when they boot.
#
#   scripts/workspace-image.sh --tarball <file>   the image as a tarball, for a node's own containerd (the test site)
#   scripts/workspace-image.sh --push <ref>       the image pushed to <ref>; refused unless WORKSPACE_IMAGE_DECISION=8a
#
#   WORK=<dir>   scratch for the downloads, the layer and crane (default /tmp/workspace-image)
#
# Run it as root in a FRESH container of the base (WORKSPACE_IMAGE_BASE): it installs the packages into that container
# with apt, then tars what the install added - every file of the packages it added (`dpkg -L`) and everything apt and
# dpkg wrote besides (alternatives, dpkg's status, ld.so's cache), found by change time - and has crane append that
# tar to the base by digest. A container that already ran it is refused, since its filesystem is no longer the base's.
#
# Pushing is decision 8 of phase1-plan-rev1.md, which is the person's: until they take 8 (a), --push refuses. Nothing
# else here writes anywhere but WORK and the tarball named.
set -euo pipefail

refuse() { echo "workspace-image: refused: $*" >&2; exit 1; }
say() { echo "workspace-image: $(date -u +%T) $*" >&2; }
usage() { grep '^#   scripts/workspace-image.sh' "$0" | sed 's/^#   //' >&2; exit 2; }

[ $# -eq 2 ] || usage
MODE=$1 OUT=$2
case "$MODE" in
  --tarball) ;;
  --push)
    [ "${WORKSPACE_IMAGE_DECISION:-}" = 8a ] \
      || refuse "pushing is decision 8 (a), the person's; set WORKSPACE_IMAGE_DECISION=8a only once they have taken it"
    ;;
  *) usage ;;
esac
[ "$(id -u)" = 0 ] || refuse "run it as root in a fresh container of the base"

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=${WORK:-/tmp/workspace-image}

# The description, from the module the page and dev-api read, so the image built is the one they name.
eval "$(node --input-type=module -e '
  const m = await import(process.argv[1] + "/pkg/dev-extension/workspace-image.mjs");
  const s = m.workspaceImageSpec();
  const hash = await m.workspaceImageHash(s);
  const v = {
    BASE: s.base, PLATFORM: s.platform, PACKAGES: s.packages.join(" "), ASSERTED: s.asserted.join(" "), MODE_SECRET: s.mode,
    GH_VERSION: s.gh.version, GH_URL: s.gh.url, GH_SHA: s.gh.sha256, GH_PATH: s.gh.path,
    KUBECTL_VERSION: s.kubectl.version, KUBECTL_URL: s.kubectl.url, KUBECTL_SHA: s.kubectl.sha256, KUBECTL_PATH: s.kubectl.path, GIT_PATHS: s.git.join(" "), PYTHON_NAME: s.python.name, PYTHON_PATH: s.python.path,
    CRANE_URL: m.WORKSPACE_IMAGE_CRANE.url, CRANE_SHA: m.WORKSPACE_IMAGE_CRANE.sha256,
    BASE_NODE: m.WORKSPACE_IMAGE_BASE_NODE, BASE_DEBIAN: m.WORKSPACE_IMAGE_BASE_DEBIAN,
    HASH: hash, LOCAL_REF: m.workspaceImageLocalRef(hash),
  };
  for (const [k, x] of Object.entries(v)) {
    if (!/^[A-Za-z0-9 ._:/@+=-]*$/.test(x)) { throw new Error(k + " holds a character this script will not pass to a shell"); }
    console.log(k + "=" + JSON.stringify(x));
  }
' "$ROOT")"

# The container has to be the base, untouched.
[ "$(node -v)" = "$BASE_NODE" ] || refuse "this is node $(node -v), not the base's $BASE_NODE"
. /etc/os-release
[ "${VERSION_CODENAME:-}" = "$BASE_DEBIAN" ] || refuse "this is Debian ${VERSION_CODENAME:-?}, not the base's $BASE_DEBIAN"
MARK=/var/lib/dev-workspace-image.started
[ ! -e "$MARK" ] || refuse "this container built the layer once already, so it is no longer the base: use a fresh container of $BASE"
rm -rf "$WORK" && mkdir -p "$WORK"
: > "$MARK"
sleep 1

# The packages. ForceIPv4 as LTE_SCRIPT has it: the node's IPv6 route to the mirror hangs apt.
say "installing $PACKAGES"
APT="apt-get -o Acquire::ForceIPv4=true -o Acquire::Retries=3 -o DPkg::Lock::Timeout=120"
dpkg-query -W -f '${binary:Package}\n' | sort > "$WORK/before"
$APT update -qq
DEBIAN_FRONTEND=noninteractive $APT install -y -qq $PACKAGES >/dev/null

say "gh $GH_VERSION and kubectl $KUBECTL_VERSION, checked by sha256"
curl -fsSL --max-time 300 -o "$WORK/gh.deb" "$GH_URL"
echo "$GH_SHA  $WORK/gh.deb" | sha256sum -c --quiet -
DEBIAN_FRONTEND=noninteractive $APT install -y -qq "$WORK/gh.deb" >/dev/null
curl -fsSL --max-time 600 -o "$WORK/kubectl" "$KUBECTL_URL"
echo "$KUBECTL_SHA  $WORK/kubectl" | sha256sum -c --quiet -
install -o root -g root -m "$MODE_SECRET" "$WORK/kubectl" "$KUBECTL_PATH"
chown root:root "$GH_PATH"
chmod "$MODE_SECRET" "$GH_PATH"
# git is the base's own, so its files are changed in place; the layer takes them by their new change time.
for g in $GIT_PATHS; do
  [ -f "$g" ] && [ ! -L "$g" ] || refuse "the base has no git binary at $g"
  chown root:root "$g"
  chmod "$MODE_SECRET" "$g"
done
# python3 by its real file, so the name everything calls stays the base's symlink.
[ "$(readlink -f "$PYTHON_NAME")" = "$PYTHON_PATH" ] && [ -f "$PYTHON_PATH" ] && [ ! -L "$PYTHON_PATH" ] \
  || refuse "$PYTHON_NAME is not the base's $PYTHON_PATH"
chown root:root "$PYTHON_PATH"
chmod "$MODE_SECRET" "$PYTHON_PATH"
dpkg-query -W -f '${binary:Package}\n' | sort > "$WORK/after"

# What the image promises, checked in the image's own filesystem before it is packed.
for b in $ASSERTED; do command -v "$b" >/dev/null || refuse "the base has no $b"; done
python3 -c 'import sys' || refuse "python3 does not run"
tmux -V >/dev/null || refuse "tmux does not run"
"$GH_PATH" --version | grep -q "gh version $GH_VERSION " || refuse "gh is not $GH_VERSION"
"$KUBECTL_PATH" version --client 2>/dev/null | grep -q "$KUBECTL_VERSION" || refuse "kubectl is not $KUBECTL_VERSION"
for b in $PACKAGES; do dpkg-query -W -f '${Status}' "$b" 2>/dev/null | grep -q 'install ok installed' || refuse "$b is not installed"; done
[ "$(stat -c '%a %U %G' "$GH_PATH")" = "${MODE_SECRET#0} root root" ] || refuse "$GH_PATH is not ${MODE_SECRET} root:root"
[ "$(stat -c '%a %U %G' "$KUBECTL_PATH")" = "${MODE_SECRET#0} root root" ] || refuse "$KUBECTL_PATH is not ${MODE_SECRET} root:root"
for g in $GIT_PATHS; do
  [ "$(stat -c '%a %U %G' "$g")" = "${MODE_SECRET#0} root root" ] || refuse "$g is not ${MODE_SECRET} root:root"
done
git --version >/dev/null || refuse "git does not run"
[ "$(stat -c '%a %U %G' "$PYTHON_PATH")" = "${MODE_SECRET#0} root root" ] || refuse "$PYTHON_PATH is not ${MODE_SECRET} root:root"
# Execute-only has to stay runnable by the uid every command runs as.
for run in "$PYTHON_NAME -c pass" "$GH_PATH --version" "$KUBECTL_PATH version --client" "git --version"; do
  # A home of its own: setpriv keeps root's, which gh and kubectl would try to write their config under.
  out=$(setpriv --reuid=1000 --regid=1000 --clear-groups env HOME=/tmp/uid1000 $run 2>&1) \
    || refuse "uid 1000 cannot run: $run: $(printf '%s' "$out" | tail -n 1)"
done

# The layer: the added packages' files and everything changed since the mark, without apt's caches, logs and lists.
say "packing the layer"
comm -13 "$WORK/before" "$WORK/after" > "$WORK/added"
{
  while read -r p; do dpkg -L "$p" 2>/dev/null || true; done < "$WORK/added"
  find /etc /usr /opt /var/lib/dpkg -xdev -cnewer "$MARK" 2>/dev/null
  echo "$KUBECTL_PATH"
  echo "$GH_PATH"
  for g in $GIT_PATHS; do echo "$g"; done
  echo "$PYTHON_PATH"
} | grep -vE '^/var/lib/dpkg/(lock|triggers/Lock)|^/var/lib/apt/|^/var/cache/|^/var/log/|/__pycache__(/|$)' \
  | sort -u | while IFS= read -r f; do
    # Each path by its real directory: in the merged-/usr base /bin is /usr/bin, and dpkg lists /bin/ip where the
    # change-time scan finds /usr/bin/ip. Packed under both names, tar makes the second a hardlink to the first, and
    # containerd, resolving both to one file, removes it and then cannot link it to itself.
    if [ -e "$f" ] || [ -L "$f" ]; then
      d=$(cd "$(dirname "$f")" && pwd -P)
      p="${d%/}/${f##*/}"
      printf '%s\n' "${p#/}"
    fi
  done | sort -u | grep -v "^${MARK#/}$" > "$WORK/files"
tar -C / --no-recursion --numeric-owner -cf "$WORK/layer.tar" -T "$WORK/files"
say "the layer holds $(wc -l < "$WORK/files") paths from $(wc -l < "$WORK/added") packages, $(du -h "$WORK/layer.tar" | cut -f1)"

say "crane, checked by sha256"
curl -fsSL --max-time 300 -o "$WORK/crane.tgz" "$CRANE_URL"
echo "$CRANE_SHA  $WORK/crane.tgz" | sha256sum -c --quiet -
tar -xzf "$WORK/crane.tgz" -C "$WORK" crane

if [ "$MODE" = --tarball ]; then
  mkdir -p "$(dirname "$OUT")"
  "$WORK/crane" append --platform "$PLATFORM" -b "$BASE" -f "$WORK/layer.tar" -t "$LOCAL_REF" -o "$OUT"
  say "wrote $OUT ($(du -h "$OUT" | cut -f1)) as $LOCAL_REF, image $("$WORK/crane" digest --tarball "$OUT"), spec hash $HASH"
else
  "$WORK/crane" append --platform "$PLATFORM" -b "$BASE" -f "$WORK/layer.tar" -t "$OUT"
  say "pushed $OUT, spec hash $HASH"
fi
