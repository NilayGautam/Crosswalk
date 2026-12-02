#!/bin/sh
# Builds the AI-free page and puts it in the command's package, where its wheel
# takes it. Run before building the command, as pnpm install-cli and the release do.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PAGE="$ROOT/cli/src/crosswalk_cli/page"

pnpm --dir "$ROOT" --filter @crosswalk/web build:offline
rm -rf "$PAGE"
cp -R "$ROOT/apps/web/out-offline" "$PAGE"
test -f "$PAGE/canvas/index.html"
echo "The offline page is in $PAGE"
