#!/usr/bin/env bash
set -euo pipefail

root=${1:?Usage: bash deploy-release.sh APP_ROOT IMAGE_NAMESPACE RELEASE_SHA}
export IMAGE_NAMESPACE=${2:?Missing image namespace}
target=${3:?Missing release SHA}
export CHAT_COMPOSE_PROJECT=${CHAT_COMPOSE_PROJECT:-myapp}
[[ "$target" =~ ^[0-9a-f]{40}$ && "$IMAGE_NAMESPACE" =~ ^[a-z0-9][a-z0-9_-]*$ ]]
root=$(cd "$root" && pwd)
export BACKEND_ENV_FILE=${BACKEND_ENV_FILE:-"$root/runtime/backend.env"}
export AUTH_ENV_FILE=${AUTH_ENV_FILE:-"$root/runtime/auth.env"}
[[ -r "$BACKEND_ENV_FILE" && -r "$AUTH_ENV_FILE" ]]
exec 9>"$root/.release.lock"
flock -n 9

settings=/dev/null
if [[ -f "$root/release.env" ]]; then settings="$root/release.env"; fi
state="$root/current-release"
previous=""
if [[ -f "$state" ]]; then
    read -r previous < "$state"
    [[ "$previous" =~ ^[0-9a-f]{40}$ ]]
fi

compose() {
    local sha=$1
    shift
    RELEASE_SHA="$sha" docker compose --env-file "$settings" --project-name "$CHAT_COMPOSE_PROJECT" \
        -f "$root/releases/$sha/docker-compose.prod.yml" "$@"
}

compose "$target" pull
# Stop the full routed application before changing its protocol version.
if ! compose "$target" stop || ! compose "$target" up -d --no-build --pull never --wait --wait-timeout 180; then
    echo "Release $target failed. Stopping the attempted release." >&2
    compose "$target" stop || true
    if [[ -n "$previous" && "$previous" != "$target" ]]; then
        echo "Restoring $previous" >&2
        compose "$previous" up -d --no-build --pull never --wait --wait-timeout 180
    fi
    exit 1
fi

printf '%s\n' "$target" > "$state.tmp"
mv -f "$state.tmp" "$state"
