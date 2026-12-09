#!/usr/bin/env bash
# Deploys the built game (dist/) to slop-cafe, with commits.json for the credits.
#
#   npm run build && scripts/deploy.sh
#
# Environment:
#   SLOP_CAFE_URL  backend URL, e.g. https://slop-cafe.lazone.at (required)
#   DEPLOY_TOKEN   deploy token of the backend (required)
#   SLUG           slug of the slop, i.e. the repository name (required)
#   HASH           build hash, default: the current commit SHA
#   NOTES          release notes shown on Discord, default: subject of the last commit
#   DIST_DIR       built game, default: dist
#
# Redeploying a hash that is already deployed is not an error (build URLs are immutable).
set -euo pipefail

: "${SLOP_CAFE_URL:?SLOP_CAFE_URL is not set (repository or organization variable)}"
: "${DEPLOY_TOKEN:?DEPLOY_TOKEN is not set (repository or organization secret)}"
: "${SLUG:?SLUG is not set (the slug of the slop, i.e. the repository name)}"
HASH="${HASH:-$(git rev-parse HEAD)}"
NOTES="${NOTES-$(git log -1 --format=%s)}"
DIST_DIR="${DIST_DIR:-dist}"

cd "$(dirname "$0")/.."

for file in index.html slop.json; do
  if [[ ! -f "$DIST_DIR/$file" ]]; then
    echo "deploy: $DIST_DIR/$file is missing, run npm run build first" >&2
    exit 1
  fi
done

node scripts/commits.mjs > commits.json
tar -czf build.tgz -C "$DIST_DIR" .

url="${SLOP_CAFE_URL%/}/api/slops/$SLUG/builds"
echo "deploy: $SLUG@$HASH -> $url ($(node -e 'console.log(require("./commits.json").length)') commits)"

status=$(curl --silent --show-error --output deploy-response.json --write-out '%{http_code}' \
  --header "Authorization: Bearer $DEPLOY_TOKEN" \
  --form-string "hash=$HASH" \
  --form "archive=@build.tgz;type=application/gzip" \
  --form "commits=@commits.json;type=application/json" \
  --form-string "notes=$NOTES" \
  "$url")

case "$status" in
  2??)
    echo "deploy: done, playable at ${SLOP_CAFE_URL%/}/play/$SLUG/b/$HASH/"
    ;;
  409)
    echo "deploy: $HASH is already deployed, nothing to do"
    ;;
  *)
    echo "deploy: failed with HTTP $status" >&2
    cat deploy-response.json >&2
    echo >&2
    exit 1
    ;;
esac
