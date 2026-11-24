#!/usr/bin/env bash
# Runs ON the deployment host (the workflow pipes it through ssh).
#   usage: remote-deploy.sh <IMAGE_VAR> <IMAGE> "<SERVICES>" <DEPLOY_DIR>
#   e.g.   remote-deploy.sh SERVER_IMAGE ghcr.io/acme/refunds-server:sha-abc "api worker" /opt/refunds/server
# Starts the new image, waits until every service is healthy / running, and goes back to the last good image if it is not.
set -euo pipefail

IMAGE_VAR="$1"; IMAGE="$2"; SERVICES="$3"; DIR="$4"
cd "$DIR"

STATE=".last_good_${IMAGE_VAR}"
PREVIOUS=""
if [ -f "$STATE" ]; then PREVIOUS="$(cat "$STATE")"; fi

# 0 = healthy; a service without a health check must stay "running" for 15 s (a crash loop shows as restarting / exited)
wait_ready() {
  local service="$1" cid status i
  cid="$(docker compose ps -q "$service")"
  [ -n "$cid" ] || { echo "no container for $service"; return 1; }
  for i in $(seq 1 36); do
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid")"
    case "$status" in
      healthy) echo "$service: healthy"; return 0 ;;
      running)
        sleep 15
        status="$(docker inspect -f '{{.State.Status}}' "$cid")"
        [ "$status" = running ] && { echo "$service: running"; return 0; }
        return 1 ;;
      unhealthy|exited|dead) return 1 ;;
    esac
    sleep 5
  done
  return 1
}

start() {
  export "$IMAGE_VAR=$1"
  docker compose pull --quiet
  docker compose up -d --no-build --remove-orphans
}

# a failed pull (wrong tag, registry login) changes nothing: the running containers keep running
export "$IMAGE_VAR=$IMAGE"
docker compose pull --quiet || { echo "::error::could not pull $IMAGE; the running version was left untouched"; exit 1; }

echo "Deploying $IMAGE (previous: ${PREVIOUS:-none})"
start "$IMAGE"

failed=0
for service in $SERVICES; do
  wait_ready "$service" || { echo "::error::$service did not become ready"; failed=1; }
done

if [ "$failed" -eq 0 ]; then
  echo "$IMAGE" > "$STATE"
  docker image prune -f >/dev/null
  docker compose ps
  echo "Deployed $IMAGE"
  exit 0
fi

echo "---- logs of the failed deployment ----"
docker compose logs --tail 80 || true
if [ -n "$PREVIOUS" ]; then
  echo "Rolling back to $PREVIOUS"
  start "$PREVIOUS"
  docker compose ps
else
  echo "No earlier good image recorded: nothing to roll back to."
fi
exit 1
