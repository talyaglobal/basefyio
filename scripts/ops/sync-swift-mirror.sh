#!/usr/bin/env bash
# Publish packages/sdk-swift to its public mirror, github.com/talyaglobal/basefyio-swift.
#
# Swift Package Manager needs Package.swift at a repository root and semver tags, which the monorepo
# cannot give. The mirror's main branch is a PURE subtree split of packages/sdk-swift: nobody commits
# to the mirror, because a mirror-only commit would break the next fast-forward. Everything the mirror
# needs (README, its CI workflow in packages/sdk-swift/.github/workflows/ci.yml) lives in the package.
#
#   scripts/ops/sync-swift-mirror.sh [--ref <git ref, default origin/main>] [--tag <x.y.z>] [--dry-run]
#
# What it does:
#   1. fetches origin and computes the subtree split of packages/sdk-swift for the ref;
#   2. reads the mirror's main (git ls-remote). It stops unless the split is the same commit (nothing to
#      do) or a descendant of the mirror's main (fast-forward). It never forces a push;
#   3. pushes the split as refs/heads/main;
#   4. with --tag: only if the tag is plain semver, does not exist on the mirror yet and the mirror's CI
#      workflow (ci.yml) has a successful run for exactly that commit (no bypass), it creates an annotated
#      tag on the split commit and pushes it. Tag first needs the branch push and a green CI run, so the
#      usual order is: run once without --tag, wait for CI, run again with --tag.
#
# --dry-run prints the plan and changes nothing, locally or remotely (the split itself writes only
# objects; no branch or tag is left behind locally).
#
# Tag format: SwiftPM resolves semantic-version tags and accepts both "1.2.3" and "v1.2.3"; this project
# uses the plain form without "v" and the script refuses anything else, so the mirror stays uniform.
#
# Credentials: the token is read per command with `gh auth token -u talyaglobal` and handed to git
# through environment config (not argv, not a file). `gh auth switch` and global git/gh config are never
# touched, and the token is never printed.
set -euo pipefail

MIRROR_REPO="talyaglobal/basefyio-swift"
MIRROR_URL="https://github.com/${MIRROR_REPO}.git"
GH_USER="talyaglobal"
PREFIX="packages/sdk-swift"
WORKFLOW="ci.yml"

REF="origin/main"
TAG=""
DRY_RUN=0

usage() {
  echo "usage: $(basename "$0") [--ref <git ref, default origin/main>] [--tag <x.y.z>] [--dry-run]" >&2
}
die() { echo "error: $*" >&2; exit 1; }
say() { echo "$*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --ref)     [ $# -ge 2 ] || { usage; exit 2; }; REF="$2"; shift 2 ;;
    --tag)     [ $# -ge 2 ] || { usage; exit 2; }; TAG="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *)         usage; exit 2 ;;
  esac
done

if [ -n "$TAG" ]; then
  # Plain semver, no leading v: MAJOR.MINOR.PATCH with optional -prerelease and +build.
  if ! printf '%s' "$TAG" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'; then
    die "tag '$TAG' is not plain semver (x.y.z, no leading v)"
  fi
fi

# Works from any worktree: operate on the worktree we are in.
cd "$(git rev-parse --show-toplevel)"
[ -x "$(git --exec-path)/git-subtree" ] || die "git subtree is not available"

say "Fetching origin ..."
git fetch --quiet origin

git rev-parse --verify --quiet "${REF}^{commit}" >/dev/null || die "ref '$REF' does not resolve to a commit"
REF_SHA="$(git rev-parse "${REF}^{commit}")"
git cat-file -e "${REF_SHA}:${PREFIX}" 2>/dev/null || die "$PREFIX does not exist at $REF"

say "Computing subtree split of $PREFIX at $REF (${REF_SHA}) ..."
# subtree prints a progress counter on stderr; keep it only if the split fails.
SPLIT_ERR="$(mktemp)"
trap 'rm -f "$SPLIT_ERR"' EXIT
SPLIT="$(git subtree split --prefix="$PREFIX" "$REF_SHA" 2>"$SPLIT_ERR")" || { tr '\r' '\n' <"$SPLIT_ERR" | tail -5 >&2; die "subtree split failed"; }
[ -n "$SPLIT" ] || die "subtree split returned nothing"
say "Split commit: $SPLIT"

# Mirror's main. ls-remote needs no token (public repository).
MIRROR_MAIN="$(git ls-remote "$MIRROR_URL" refs/heads/main | awk '{print $1}')"
if [ -z "$MIRROR_MAIN" ]; then
  say "Mirror main: (does not exist yet; the push creates it)"
  RELATION="new"
else
  say "Mirror main: $MIRROR_MAIN"
  if [ "$MIRROR_MAIN" = "$SPLIT" ]; then
    RELATION="same"
  else
    # Bring the mirror's objects in without creating any ref (FETCH_HEAD only).
    git fetch --quiet "$MIRROR_URL" refs/heads/main
    if git merge-base --is-ancestor "$MIRROR_MAIN" "$SPLIT"; then
      RELATION="ff"
    else
      RELATION="diverged"
    fi
  fi
fi

case "$RELATION" in
  diverged)
    die "the split ($SPLIT) is not a descendant of the mirror's main ($MIRROR_MAIN). Refusing: this script never forces a push. Either $REF is older than what was published, or the mirror received a commit of its own."
    ;;
  same)
    say "The mirror's main already equals the split of $REF: nothing to push."
    if [ -z "$TAG" ]; then exit 0; fi
    ;;
  ff)  say "The split is a fast-forward of the mirror's main." ;;
  new) say "The mirror has no main yet." ;;
esac

# Token, per command. Never printed.
token() { gh auth token -u "$GH_USER" 2>/dev/null; }
# Run git with the token as an Authorization header supplied through environment config.
git_push() {
  local tok auth
  tok="$(token)" || true
  [ -n "$tok" ] || die "no gh token for user $GH_USER (gh auth token -u $GH_USER failed)"
  auth="$(printf 'x-access-token:%s' "$tok" | base64 | tr -d '\n')"
  GIT_CONFIG_COUNT=2 \
  GIT_CONFIG_KEY_0="credential.helper" GIT_CONFIG_VALUE_0="" \
  GIT_CONFIG_KEY_1="http.https://github.com/.extraheader" GIT_CONFIG_VALUE_1="AUTHORIZATION: basic ${auth}" \
  GIT_TERMINAL_PROMPT=0 \
    git push --quiet "$@"
}

if [ -n "$TAG" ]; then
  if git ls-remote --tags "$MIRROR_URL" "refs/tags/${TAG}" "refs/tags/${TAG}^{}" | grep -q .; then
    die "tag $TAG already exists on the mirror"
  fi
  tok="$(token)" || true
  [ -n "$tok" ] || die "no gh token for user $GH_USER (gh auth token -u $GH_USER failed)"
  RUNS="$(GH_TOKEN="$tok" gh run list -R "$MIRROR_REPO" --workflow "$WORKFLOW" --commit "$SPLIT" \
            --status success --json databaseId --jq 'length' 2>&1)" \
    || die "could not list the mirror's CI runs (gh said: $RUNS). If the workflow is not found, the mirror's main does not contain .github/workflows/ci.yml yet: sync it first."
  unset tok
  if [ "${RUNS:-0}" -lt 1 ]; then
    die "no successful run of the mirror's $WORKFLOW exists for commit $SPLIT. Push the branch first (run without --tag), wait for CI to pass, then run again with --tag $TAG."
  fi
  say "Mirror CI: a successful $WORKFLOW run exists for $SPLIT."
fi

if [ "$DRY_RUN" -eq 1 ]; then
  say ""
  say "DRY RUN, nothing changed."
  if [ "$RELATION" = "same" ]; then
    say "  would push branch: nothing (mirror main already at $SPLIT)"
  else
    say "  would push: $SPLIT -> ${MIRROR_URL} refs/heads/main (fast-forward, no force)"
  fi
  [ -z "$TAG" ] || say "  would create annotated tag $TAG on $SPLIT and push it to refs/tags/$TAG"
  exit 0
fi

if [ "$RELATION" != "same" ]; then
  say "Pushing $SPLIT to ${MIRROR_REPO} main ..."
  git_push "$MIRROR_URL" "${SPLIT}:refs/heads/main"
  say "Pushed."
fi

if [ -n "$TAG" ]; then
  # Build the annotated tag object directly: no local tag ref is created.
  TAGGER="$(git var GIT_COMMITTER_IDENT)"
  TAG_OBJ="$(printf 'object %s\ntype commit\ntag %s\ntagger %s\n\nbasefyio Swift SDK %s\n' \
              "$SPLIT" "$TAG" "$TAGGER" "$TAG" | git mktag)"
  say "Pushing tag $TAG ($TAG_OBJ) ..."
  git_push "$MIRROR_URL" "${TAG_OBJ}:refs/tags/${TAG}"
  say "Tagged $TAG."
fi
say "Done."
