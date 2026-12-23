#!/usr/bin/env bash
# Runs ON the deployment host (the workflow pipes it through ssh).
#   usage: remote-deploy.sh <IMAGE_VAR> <IMAGE> "<SERVICES>" <DEPLOY_DIR> ["<CHECK>"]
#   e.g.   remote-deploy.sh SERVER_IMAGE 123456789012.dkr.ecr.us-west-2.amazonaws.com/refunds-server:sha-abc "api worker" /opt/refunds/server "api node dist/dbCheck.js"
# Starts the new image, waits until every service is healthy / running, and goes back to the last good image if it is not.
# CHECK (optional) = "<service> <command>", run inside that container once everything is healthy (the server uses it to test the database).
set -euo pipefail

# One deploy at a time on this host. The client and server workflows both start on a push to main and deploy here; the prune at the end of
# one (docker image prune -a) deleted the other's image while it was still being pulled ("failed to Lchown ... no such file or directory",
# 2026-12-23). The lock is held until this script exits; a deploy that cannot get it within 20 minutes stops before changing anything.
LOCK=/tmp/refunzo-deploy.lock
if command -v flock >/dev/null 2>&1; then
  [ -e "$LOCK" ] || touch "$LOCK"
  exec 9<"$LOCK" # read-only is enough for flock, so a lock file another deploy user created still works
  if ! flock -n 9; then
    echo "another deploy is running on this host: waiting for it (up to 20 minutes)"
    flock -w 1200 9 || { echo "::error::another deploy held the host for 20 minutes; nothing was changed"; exit 1; }
  fi
else
  echo "::warning::flock is not installed on this host: deploys are not serialized"
fi

IMAGE_VAR="$1"; IMAGE="$2"; SERVICES="$3"; DIR="$4"; CHECK="${5:-}"
cd "$DIR"

STATE=".last_good_${IMAGE_VAR}"
PREVIOUS=""
if [ -f "$STATE" ]; then PREVIOUS="$(cat "$STATE")"; fi

# 0 = every container of the service is ready (a service can have several, e.g. worker replicas)
wait_ready() {
  local service="$1" cids cid
  cids="$(docker compose ps -q "$service")"
  [ -n "$cids" ] || { echo "no container for $service"; return 1; }
  for cid in $cids; do
    wait_container "$service" "$cid" || return 1
  done
}

# 0 = healthy; a container without a health check must stay "running" for 15 s (a crash loop shows as restarting / exited)
wait_container() {
  local service="$1" cid="$2" status i
  for i in $(seq 1 36); do
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid")"
    case "$status" in
      healthy) echo "$service ${cid:0:12}: healthy"; return 0 ;;
      running)
        sleep 15
        status="$(docker inspect -f '{{.State.Status}}' "$cid")"
        [ "$status" = running ] && { echo "$service ${cid:0:12}: running"; return 0; }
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
  # -a: also the earlier sha-* images (only dangling ones went before, so every deploy left one behind and the small disk filled up);
  # a rollback pulls its image from the registry again, so nothing is lost
  docker image prune -a -f >/dev/null
  docker compose ps
  echo "Deployed $IMAGE"
  if [ -n "$CHECK" ]; then
    echo "---- post-deploy check: $CHECK ----"
    # no rollback here: the image is healthy, so a failure points outside it (database down, network, .env.production)
    # shellcheck disable=SC2086
    if ! docker compose exec -T $CHECK; then
      echo "::error::post-deploy check failed ($CHECK); the new version keeps running"
      exit 1
    fi
  fi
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
