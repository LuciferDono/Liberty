#!/usr/bin/env bash
# Bring engines/vnv up to date with trustno1-coder/VIctory-NVIDIA main without losing our changes to it.
# Branch `vnv-upstream` holds only their pristine snapshots (it began at the import, 6cbf5d8). This puts
# their newest snapshot there as a commit, then merges that branch into the current branch: git's
# three-way merge keeps our commits to engines/vnv and stops only where both sides changed the same lines.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd); src=$repo/../CC/oracle/vnv
git -C "$src" pull --ff-only
wt=$(mktemp -d)
git -C "$repo" worktree add -q "$wt" vnv-upstream
rm -rf "$wt/engines/vnv" && mkdir -p "$wt/engines/vnv"
git -C "$src" archive HEAD | tar -x -C "$wt/engines/vnv"
git -C "$src" log -1 --format='%h trustno1-coder/VIctory-NVIDIA main %cI' > "$wt/engines/vnv.UPSTREAM"
git -C "$wt" add -A engines/vnv engines/vnv.UPSTREAM
git -C "$wt" commit -qm "vnv upstream: $(cat "$wt/engines/vnv.UPSTREAM")" || echo "upstream unchanged"
git -C "$repo" worktree remove "$wt"
git -C "$repo" merge --no-ff -m "Merge their engine's update: $(git -C "$repo" show vnv-upstream:engines/vnv.UPSTREAM)" vnv-upstream
echo "engines/vnv merged with upstream $(git -C "$repo" show vnv-upstream:engines/vnv.UPSTREAM)"
