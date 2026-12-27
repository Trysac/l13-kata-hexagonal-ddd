#!/bin/sh
# D4: judging-rush on both implementations (PostgreSQL 17 in compose). Run on a quiet machine.
set -eu
POSTGRES_PASSWORD=$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("hex"))')
export POSTGRES_PASSWORD
cleanup() { docker rm -f l13-k6 >/dev/null 2>&1 || true; docker compose down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM
cleanup
docker compose up -d --build --wait --quiet-pull postgres server control
node scripts/load.ts --out "evidence/$(date +%F)" "$@"
