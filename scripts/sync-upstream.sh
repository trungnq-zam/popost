#!/usr/bin/env bash
# Brings this fork up to date with PopostAI/popost (P0-1 of docs/remake-kit): fast-forwards to upstream/main when the
# branch has nothing of its own, merges upstream/main otherwise (the fork's main carries the remake kit), then rebuilds
# and runs every check. The kit lives outside the popost core (packages/remake-kit, docs/remake-kit), so the merge does
# not touch it; a conflict means someone changed the core here: the script stops (git merge --abort) and says so.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/PopostAI/popost.git
git fetch upstream --tags

branch="$(git rev-parse --abbrev-ref HEAD)"
if [ -n "$(git status --porcelain)" ]; then
  echo "sync-upstream: the working tree has changes; commit or set them aside first" >&2
  exit 1
fi
if git merge-base --is-ancestor upstream/main HEAD; then
  echo "sync-upstream: $branch already has upstream/main"
elif git merge-base --is-ancestor HEAD upstream/main; then
  git merge --ff-only upstream/main
elif ! git merge --no-edit --signoff upstream/main; then
  git merge --abort
  echo "sync-upstream: merging upstream/main into $branch conflicts: the popost core was changed in this fork; resolve by hand" >&2
  exit 1
fi

npm ci
npm run build:skill
npm run check
npm run build:kit
npm run check:kit
echo "sync-upstream: $branch is at $(git log --oneline -1)"
