#!/usr/bin/env bash
set -euo pipefail

root=${1:?Usage: bash deploy-release.sh APP_ROOT IMAGE_NAMESPACE RELEASE_SHA_OR_legacy}
export IMAGE_NAMESPACE=${2:?Missing image namespace}
target=${3:?Missing release SHA or legacy}
[[ "$target" == legacy || "$target" =~ ^[0-9a-f]{40}$ ]]
[[ "$IMAGE_NAMESPACE" =~ ^[a-z0-9][a-z0-9_-]*$ ]]
root=$(cd "$root" && pwd -P)
cd "$root"
export CHAT_APP_ROOT="$root"
export COMPOSE_REMOVE_ORPHANS=false
app_services=(auth-backend backend-a backend-b frontend)
state="$root/current-release"
legacy="$root/legacy-rollback"
settings=/dev/null
if [[ -f "$root/release.env" ]]; then settings="$root/release.env"; fi

exec 9>"$root/.release.lock"
flock -n 9

die() { echo "$*" >&2; exit 1; }

export BACKEND_ENV_FILE=${BACKEND_ENV_FILE:-"$root/runtime/backend.env"}
export AUTH_ENV_FILE=${AUTH_ENV_FILE:-"$root/runtime/auth.env"}
[[ -r "$BACKEND_ENV_FILE" && -r "$AUTH_ENV_FILE" && -f "$root/Caddyfile" ]] ||
    die "Prepared runtime files and Caddyfile must exist in $root"

# Identify the running edge without reading its environment or changing it.
edge_filters=(--filter label=com.docker.compose.service=caddy)
if [[ -n "${CHAT_COMPOSE_PROJECT:-}" ]]; then
    edge_filters+=(--filter "label=com.docker.compose.project=$CHAT_COMPOSE_PROJECT")
else
    edge_filters+=(--filter "label=com.docker.compose.project.working_dir=$root")
fi
caddy=$(docker ps -q "${edge_filters[@]}")
[[ -n "$caddy" && "$caddy" != *$'\n'* ]] || die "Expected one running Caddy container for $root"
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$caddy")
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "Invalid Compose project on Caddy"

container_for() {
    local id
    id=$(docker ps -aq --filter "label=com.docker.compose.project=$project" \
        --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False)
    [[ -n "$id" && "$id" != *$'\n'* ]] || die "Expected one existing $1 container"
    printf '%s\n' "$id"
}

caddy_volume() {
    local mount
    mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Destination .Name}}{{end}}{{end}}' "$caddy" |
        awk -v destination="$1" '$1 == destination { print $2 }')
    [[ -n "$mount" && "$mount" != *$'\n'* ]] || die "Missing existing Caddy volume for $1"
    printf '%s\n' "$mount"
}

networks_for() {
    docker inspect -f '{{range $name, $settings := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$1"
}

CADDY_IMAGE=$(docker inspect -f '{{.Config.Image}}' "$caddy")
export CADDY_IMAGE
CADDY_DATA_VOLUME=$(caddy_volume /data)
CADDY_CONFIG_VOLUME=$(caddy_volume /config)
export CADDY_DATA_VOLUME CADDY_CONFIG_VOLUME
backend_id=$(container_for backend-a)
CHAT_NETWORK=$(comm -12 <(networks_for "$caddy" | sed '/^$/d' | sort -u) \
    <(networks_for "$backend_id" | sed '/^$/d' | sort -u))
[[ -n "$CHAT_NETWORK" && "$CHAT_NETWORK" != *$'\n'* ]] ||
    die "Caddy and backend-a must share one application network"
export CHAT_NETWORK
for service in "${app_services[@]}"; do
    id=$(container_for "$service")
    networks_for "$id" | grep -Fx "$CHAT_NETWORK" >/dev/null ||
        die "$service is outside the existing Caddy application network"
done

compose() {
    local sha=$1
    shift
    RELEASE_SHA="$sha" docker compose --project-directory "$root" --env-file "$settings" \
        --project-name "$project" -f "$root/releases/$sha/docker-compose.prod.yml" "$@"
}

legacy_files() {
    legacy_args=()
    local file
    while IFS= read -r file; do
        [[ "$file" = /* && -r "$file" ]] || die "Missing legacy Compose file: $file"
        legacy_args+=(-f "$file")
    done < "$legacy/config-files"
    (( ${#legacy_args[@]} )) || die "No legacy Compose files recorded"
}

legacy_compose() {
    docker compose --project-directory "$root" --project-name "$project" \
        "${legacy_args[@]}" -f "$legacy/images.yml" "$@"
}

capture_legacy() {
    local files file service id image tag template
    files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$caddy")
    [[ -n "$files" && "$files" != '<no value>' ]] || die "Cannot locate the existing legacy Compose files"
    # Keep the original Compose files and privately record only file paths and local image aliases.
    umask 077
    mkdir -p "$legacy"
    IFS=, read -ra original_files <<< "$files"
    for file in "${original_files[@]}"; do
        [[ "$file" = /* && -r "$file" ]] || die "Missing legacy Compose file: $file"
    done
    template="$legacy/images.yml.tmp"
    printf 'services:\n' > "$template"
    for service in "${app_services[@]}"; do
        id=$(container_for "$service")
        image=$(docker inspect -f '{{.Image}}' "$id")
        [[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]] || die "Cannot pin legacy image for $service"
        tag="local-chat-legacy/$project-$service:${image#sha256:}"
        docker image tag "$image" "$tag"
        printf '  %s:\n    image: %s\n    pull_policy: never\n' "$service" "$tag" >> "$template"
    done
    printf '%s\n' "${original_files[@]}" > "$legacy/config-files"
    mv -f "$template" "$legacy/images.yml"
}

previous=""
if [[ -f "$state" ]]; then
    read -r previous < "$state"
    [[ "$previous" =~ ^[0-9a-f]{40}$ ]] || die "Invalid current-release marker"
    [[ -r "$root/releases/$previous/docker-compose.prod.yml" ]] || die "Missing current release configuration"
elif [[ "$target" != legacy && ! -f "$legacy/images.yml" ]]; then
    capture_legacy
fi

if [[ -z "$previous" || "$target" == legacy ]]; then
    [[ -r "$legacy/config-files" && -r "$legacy/images.yml" ]] || die "No legacy rollback recorded"
    legacy_files
    legacy_compose config --quiet
    legacy_images=$(legacy_compose config --images "${app_services[@]}")
    while IFS= read -r tag; do
        docker image inspect "$tag" >/dev/null || die "Missing pinned legacy image: $tag"
    done <<< "$legacy_images"
fi
if [[ -n "$previous" ]]; then
    compose "$previous" config --quiet
fi

if [[ "$target" != legacy ]]; then
    compose "$target" config --quiet
    compose "$target" pull "${app_services[@]}"
fi

start_app() {
    local version=$1
    local options=(up -d --no-deps --no-build --pull never --wait --wait-timeout 180)
    if [[ "$version" == legacy ]]; then
        legacy_compose "${options[@]}" "${app_services[@]}"
    else
        compose "$version" "${options[@]}" "${app_services[@]}"
    fi
}

stop_app() {
    if [[ "$1" == legacy ]]; then
        legacy_compose stop "${app_services[@]}"
    else
        compose "$1" stop "${app_services[@]}"
    fi
}

# Stop every application service before changing its protocol. Caddy stays up.
from=${previous:-legacy}
if ! stop_app "$from" || ! start_app "$target"; then
    echo "Release $target failed. Restoring $from." >&2
    stop_app "$target" || true
    start_app "$from"
    exit 1
fi

if [[ "$target" == legacy ]]; then
    rm -f -- "$state"
else
    printf '%s\n' "$target" > "$state.tmp"
    mv -f "$state.tmp" "$state"
fi
