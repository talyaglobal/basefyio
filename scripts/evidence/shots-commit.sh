#!/usr/bin/env bash
# Commits the website screenshots to development when a picture changed (marketing-shots.yml).
#   scripts/evidence/shots-commit.sh "<commit message>"
set -euo pipefail
git add apps/website/public/shots
if git diff --cached --quiet -- apps/website/public/shots; then echo "No visible change."; exit 0; fi
git config user.name talyaglobal
git config user.email talyaglobal@talyasmart.com
git commit -m "$1"
git pull --rebase origin development
git push origin HEAD:development
