#!/bin/sh
# D4: judging-rush on both implementations (PostgreSQL 17 in compose). Run on a quiet machine.
set -eu
POSTGRES_PASSWORD=$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("hex"))')
export POSTGRES_PASSWORD
LOGS=${LOGS:-evidence/$(date +%F)}
cleanup() { docker rm -f l13-k6 >/dev/null 2>&1 || true; docker compose down -v --remove-orphans >/dev/null 2>&1 || true; }
# `down` removes the containers with their logs: when the run fails, keep how each server ended first.
keep_logs() {
  mkdir -p "$LOGS"
  for service in server control; do
    id=$(docker compose ps -aq "$service" 2>/dev/null) || continue
    [ -n "$id" ] || continue
    {
      docker inspect -f 'status={{.State.Status}} exit={{.State.ExitCode}} oomKilled={{.State.OOMKilled}}' "$id"
      docker logs --tail 2000 "$id" 2>&1
    } >"$LOGS/$service-failure.log" || true
    echo "$service: $(head -1 "$LOGS/$service-failure.log") (log in $LOGS/$service-failure.log)" >&2
  done
}
finish() {
  status=$?
  trap - EXIT INT TERM
  [ "$status" -eq 0 ] || keep_logs
  cleanup
  exit "$status"
}
cleanup
trap finish EXIT INT TERM
docker compose up -d --build --wait --quiet-pull postgres server control
for url in 21300 21310; do
  node -e 'const u=process.argv[1];(async()=>{for(let i=0;i<60;i++){try{if((await fetch(u)).ok)return}catch{}await new Promise(r=>setTimeout(r,500))}process.exit(1)})()' "http://127.0.0.1:$url/healthz"
done
node scripts/load.ts --out "evidence/$(date +%F)" "$@"
