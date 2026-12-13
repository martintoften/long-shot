#!/bin/sh
# Serialize npm commands across concurrent agents. Usage: scripts/npm-locked.sh install -w @maptap/api foo
LOCK="$(dirname "$0")/../.scratch/npm.lock"
mkdir -p "$(dirname "$LOCK")"
until mkdir "$LOCK" 2>/dev/null; do sleep 1; done
trap 'rmdir "$LOCK"' EXIT INT TERM
cd "$(dirname "$0")/.." && npm "$@"
