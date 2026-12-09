#!/usr/bin/env bash
# Deploy slop-cafe on lazone, the homelab (hostname poweredge): pull the latest main, rebuild the
# image, recreate the compose stack behind Traefik (https://slop-cafe.lazone.at).
#
# Secrets live in .env next to this script; it is gitignored and passed to the container by
# compose. Data lives in the slop-cafe-data volume and survives every deployment.
# Full procedure: docs/DEPLOY.md.
set -euo pipefail

if [ "$(hostname)" != "poweredge" ]; then
  echo "deploy.sh runs on poweredge only (this is $(hostname))" >&2
  exit 1
fi

cd "$(dirname "$(readlink -f "$0")")"

if [ ! -f .env ]; then
  echo "error: .env missing next to deploy.sh (copy .env.example, see docs/DEPLOY.md)" >&2
  exit 1
fi

git switch main
git pull --ff-only origin main

docker compose build
docker compose up -d --remove-orphans

docker compose ps
