#!/bin/sh
# Installs the `crosswalk` command from its latest GitHub release.
#
#   curl -LsSf https://github.com/NilayGautam/Crosswalk/releases/latest/download/install.sh | sh
#
# It needs nothing else: uv is installed first when it is missing, and uv brings
# its own Python. Run it again to update. Set CROSSWALK_VERSION=0.3.0 to install
# one version. The crosswalk command updates itself with this script, one version
# at a time, and sets CROSSWALK_QUIET=1 to leave out the closing instructions.
set -eu

REPO="https://github.com/NilayGautam/Crosswalk"
ORIGINAL_PATH="$PATH"

say() {
  printf '%s\n' "$*"
}

if ! command -v curl >/dev/null 2>&1; then
  say "crosswalk needs curl to install. Install curl, then run this again." >&2
  exit 1
fi

if ! command -v uv >/dev/null 2>&1; then
  say "Installing uv, which runs the crosswalk command..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi

if [ -n "${CROSSWALK_VERSION:-}" ]; then
  version="${CROSSWALK_VERSION#v}"
else
  # The latest release's page redirects to its tag, so no GitHub API call is needed.
  latest="$(curl -fsSL -o /dev/null -w '%{url_effective}' "$REPO/releases/latest")"
  version="${latest##*/tag/v}"
  case "$version" in
    "" | */*)
      say "The latest crosswalk release could not be found. Check $REPO/releases." >&2
      exit 1
      ;;
  esac
fi

base="$REPO/releases/download/v$version"
say "Installing crosswalk $version..."
uv tool install --force --python 3.13 \
  "crosswalk-cli @ $base/crosswalk_cli-$version-py3-none-any.whl" \
  --with "crosswalk-runtime @ $base/crosswalk_runtime-$version-py3-none-any.whl"

if [ -n "${CROSSWALK_QUIET:-}" ]; then
  exit 0
fi

say
if (PATH="$ORIGINAL_PATH"; command -v crosswalk >/dev/null 2>&1); then
  say "Done. Open a terminal in a folder of data files and run: crosswalk"
else
  uv tool update-shell >/dev/null 2>&1 || true
  say "Done. Open a new terminal window in a folder of data files and run: crosswalk"
fi
