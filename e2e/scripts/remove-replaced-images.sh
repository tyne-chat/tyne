#!/usr/bin/env bash
set -euo pipefail

# Removes the E2E images that a later build replaced (tyne-chat/tyne#1498).
#
# Each build moves the fluxer-e2e/*:local tags to its new images. Docker keeps the ones they named
# before, untagged, until somebody removes them: about 240 in the maintainers' sandbox in a month.
#
# Only images with the label that docker-compose.e2e-build.yml gives them, by ID and without --force:
# Docker then refuses one that a container still uses (a stack left up by --no-cleanup), and the next
# run tries it again. Never `docker image prune`, which takes other projects' images too.

LABEL="chat.tyne.image-set=e2e"

removed=0
kept=0
while IFS= read -r id; do
  if docker image rm "$id" >/dev/null 2>&1; then
    removed=$((removed + 1))
  else
    kept=$((kept + 1))
  fi
done < <(docker image ls --quiet --no-trunc --filter dangling=true --filter "label=$LABEL" | sort -u)

if [ "$removed" -gt 0 ]; then
  echo "🧹 Removed $removed replaced E2E images."
fi
if [ "$kept" -gt 0 ]; then
  echo "ℹ️  Kept $kept replaced E2E images that Docker would not remove (still in use?); the next run tries again."
fi
