#!/usr/bin/env bash
# Type-checks the published surface the way a user sees it: pack the package,
# install the tarball into an empty project, compile test/types/check.ts against it.
# Needs `tsc` on PATH (CI installs typescript with npx).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
tarball="$(cd "$here" && npm pack --silent --pack-destination "$tmp")"
mkdir "$tmp/project" && cd "$tmp/project"
printf '{"name":"types-check","private":true,"type":"module"}\n' > package.json
npm install --silent --no-audit --no-fund --ignore-scripts "$tmp/$tarball"
cp "$here/test/types/check.ts" "$here/test/types/tsconfig.json" .
tsc -p tsconfig.json
echo "types ok"
