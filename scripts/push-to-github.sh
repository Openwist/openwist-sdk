#!/usr/bin/env bash
# Puts this tree on a new branch of the GitHub repository and opens a pull request.
# It never writes to main. Run it from a machine where you are signed in to GitHub
# (gh auth login, or an SSH key) with an account that can push to the repository.
#
#   ./scripts/push-to-github.sh                      # Openwist/openwist-sdk, branch sdk-0.2.0
#   REPO=Openwist/openwist-sdk BRANCH=sdk-0.2.1 ./scripts/push-to-github.sh
#   REPO_URL=git@github.com:Openwist/openwist-sdk.git ./scripts/push-to-github.sh
set -euo pipefail

REPO="${REPO:-Openwist/openwist-sdk}"
REPO_URL="${REPO_URL:-https://github.com/${REPO}.git}"
BRANCH="${BRANCH:-sdk-0.2.0}"
TITLE="${TITLE:-Openwist SDK 0.2.0}"
here="$(cd "$(dirname "$0")/.." && pwd)"

if [ "$BRANCH" = "main" ] || [ "$BRANCH" = "master" ]; then
  echo "Refusing to push to $BRANCH. Use a branch and a pull request." >&2; exit 1
fi
command -v git >/dev/null || { echo "git is not installed." >&2; exit 1; }
git config user.name >/dev/null || { echo "Set your name first: git config --global user.name \"Your Name\"" >&2; exit 1; }
git config user.email >/dev/null || { echo "Set your email first: git config --global user.email you@example.com" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
echo "Cloning $REPO_URL ..."
git clone --quiet "$REPO_URL" "$work/repo"
cd "$work/repo"

default="$(git symbolic-ref --quiet --short HEAD || echo main)"
if git rev-parse --verify --quiet HEAD >/dev/null; then
  git checkout --quiet -b "$BRANCH"
else
  echo "The repository is empty; the first commit has to be made on $default."
  echo "Create an initial commit on GitHub first (for example by adding a README), then run this again." >&2
  exit 1
fi

# Replace the tree with this one. Files that are not in this tree are removed on the branch,
# so the pull request shows exactly what changes; nothing is lost from history.
git rm -rq --ignore-unmatch . >/dev/null 2>&1 || true
find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
(cd "$here" && tar --exclude='.git' --exclude='__pycache__' --exclude='.pytest_cache' \
    --exclude='node_modules' --exclude='dist' --exclude='build' --exclude='*.egg-info' \
    --exclude='*.pyc' --exclude='*.tgz' --exclude='*.whl' -cf - .) | tar -xf -
git add -A

if git diff --cached --quiet; then
  echo "Nothing to change: the repository already matches this tree."; exit 0
fi
git status --short | head -50
git commit --quiet -m "$TITLE" -m "Images, voice, web search, conversations, a chat CLI, batch runs, recipes and workflows for Python and JavaScript; the matching /v1 gateway endpoints; CI; and trusted publishing to PyPI and npm."
git push --set-upstream origin "$BRANCH"

if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  gh pr create --repo "$REPO" --base "$default" --head "$BRANCH" --title "$TITLE" \
    --body "See RELEASING.md for the one-time settings to switch on before the first tagged release. CI runs on this pull request." || true
else
  echo "Branch pushed. Open the pull request at: https://github.com/${REPO}/pull/new/${BRANCH}"
fi
