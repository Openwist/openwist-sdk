#!/usr/bin/env bash
# Usage: scripts/verify-release.sh python|js <tag>
# The tag must be python-vX.Y.Z or js-vX.Y.Z and X.Y.Z must equal the version in the source.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
kind="${1:-}"; tag="${2:-}"
case "$kind" in
  python) prefix="python-v"; file="$root/python/src/openwist/version.py"
          have="$(sed -n 's/^__version__ = "\(.*\)"$/\1/p' "$file")" ;;
  js)     prefix="js-v"; file="$root/js/package.json"
          have="$(node -p "require('$file').version")" ;;
  *) echo "usage: $0 python|js <tag>" >&2; exit 2 ;;
esac
case "$tag" in
  "$prefix"*) want="${tag#"$prefix"}" ;;
  *) echo "Tag '$tag' must start with '$prefix'." >&2; exit 1 ;;
esac
if ! [[ "$want" =~ ^[0-9]+\.[0-9]+\.[0-9]+([abrc.-][0-9A-Za-z.-]*)?$ ]]; then
  echo "Tag version '$want' is not a version number." >&2; exit 1
fi
if [ -z "$have" ]; then echo "Could not read the version from $file." >&2; exit 1; fi
if [ "$want" != "$have" ]; then
  echo "Tag says $want but the source says $have. Fix one of them and tag again." >&2; exit 1
fi
if [ "$kind" = js ] && ! grep -q "^## $want\$" "$root/js/CHANGELOG.md"; then
  echo "js/CHANGELOG.md has no '## $want' section." >&2; exit 1
fi
echo "$kind $have matches $tag"
