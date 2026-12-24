#!/usr/bin/env bash
# Brings this fork up to date with PopostAI/popost (P0-1 of docs/remake-kit): fast-forwards main to upstream/main,
# then rebuilds and runs every check. The remake kit lives outside the popost core, so a fast-forward never conflicts with
# it; if main has diverged, the script stops and says so instead of merging.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/PopostAI/popost.git
git fetch upstream --tags

branch="$(git rev-parse --abbrev-ref HEAD)"
if [ -n "$(git status --porcelain)" ]; then
  echo "sync-upstream: the working tree has changes; commit or set them aside first" >&2
  exit 1
fi
if git merge-base --is-ancestor HEAD upstream/main; then
  git merge --ff-only upstream/main
else
  echo "sync-upstream: $branch has commits upstream/main does not have; merge by hand (git merge upstream/main) and resolve" >&2
  exit 1
fi

npm ci
npm run build:skill
npm run check
npm run build:kit
npm run check:kit
echo "sync-upstream: $branch is at $(git log --oneline -1)"
