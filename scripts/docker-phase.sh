#!/bin/sh
# Docker phase (odd/tasks/docker-phase.md). D1: acceptance suite on PostgreSQL 17 through compose.
# D2 and D3: Testcontainers suites. D4 (`make docker-load`) is separate: it needs a quiet machine.
# Every container has a memory limit and is removed at the end.
set -eu
PNPM=${PNPM:-"npx -y pnpm@10.34.9"}
POSTGRES_PASSWORD=$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("hex"))')
export POSTGRES_PASSWORD
cleanup() { docker compose down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

echo "==> D1: compose up (PostgreSQL 17, both implementations)"
cleanup
docker compose up -d --build --wait --quiet-pull
for url in 21300 21301 21310 21311; do
  node -e 'const u=process.argv[1];(async()=>{for(let i=0;i<60;i++){try{if((await fetch(u)).ok)return}catch{}await new Promise(r=>setTimeout(r,500))}process.exit(1)})()' "http://127.0.0.1:$url/healthz"
done
node scripts/conformance.ts --app control --suite all --external
node scripts/conformance.ts --app hexagonal --suite all --external
cleanup

echo "==> D2 + D3: Testcontainers (PostgreSQL contract, Mailpit, Jaeger)"
$PNPM exec vitest run -c vitest.docker.config.ts
echo "docker-phase: OK"
