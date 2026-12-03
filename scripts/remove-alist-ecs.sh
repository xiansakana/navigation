#!/bin/bash
# Retire the AList container and its app image while preserving its user data.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ "$ROOT" != /opt/navigation || "$(id -u)" != 0 ]]; then
    echo "AList retirement is restricted to the root-owned production checkout." >&2
    exit 1
fi
docker info >/dev/null

python3 - "$ROOT/portal/config.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as config_file:
    config = json.load(config_file)
if any(service.get("id") == "alist" for service in config.get("services", [])):
    raise SystemExit("Portal still registers the retired AList route")
PY

container_id="$(docker inspect --format '{{.Id}}' alist 2>/dev/null || true)"
if [[ -n "$container_id" ]]; then
    python3 - "$container_id" "$ROOT" <<'PY'
import json
import os
import subprocess
import sys

container_id, root = sys.argv[1:]
container = json.loads(subprocess.check_output(["docker", "inspect", container_id], universal_newlines=True))[0]
labels = container.get("Config", {}).get("Labels") or {}
if container.get("Name") != "/alist" or labels.get("com.docker.compose.project") != "alist" or labels.get("com.docker.compose.service") != "alist":
    raise SystemExit("Refusing to stop a container that does not match the retired AList service")
mounts = {
    (os.path.realpath(mount.get("Source", "")), mount.get("Destination"))
    for mount in container.get("Mounts", [])
    if mount.get("Type") == "bind"
}
expected = {
    (os.path.realpath(os.path.join(root, "alist", "data")), "/opt/alist/data"),
    (os.path.realpath(os.path.join(root, "alist", "files")), "/data/files"),
}
if mounts != expected:
    raise SystemExit("Refusing to remove AList container because its data mounts differ from the retained directories")
PY
    state="$(docker inspect --format '{{.State.Status}}' "$container_id")"
    if [[ "$state" == running ]]; then
        docker stop --time 20 "$container_id"
    fi
    docker rm "$container_id"
    echo "removed the AList container; bind-mounted data was left in place"
else
    echo "AList container already absent"
fi

while IFS= read -r image_tag; do
    [[ -n "$image_tag" ]] || continue
    users="$(docker ps -aq --filter "ancestor=$image_tag")"
    if [[ -n "$users" ]]; then
        echo "AList image tag still used by another container; keeping it: $image_tag" >&2
        continue
    fi
    docker image rm "$image_tag"
done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | awk 'tolower($0) ~ /alist/')

if docker inspect alist >/dev/null 2>&1; then
    echo "AList container still exists after retirement." >&2
    exit 1
fi
if ss -ltnH 'sport = :5244' | grep -q .; then
    echo "Port 5244 is still listening after AList retirement." >&2
    exit 1
fi
if docker network inspect alist_default >/dev/null 2>&1; then
    network_endpoints="$(docker network inspect --format '{{json .Containers}}' alist_default)"
    if [[ "$network_endpoints" != "{}" && "$network_endpoints" != "null" ]]; then
        echo "AList Docker network still has attached containers: $network_endpoints" >&2
        exit 1
    fi
    docker network rm alist_default
fi
for stale_secret in "$ROOT/alist/.env" "$ROOT/alist/tokens.env"; do
    if [[ -L "$stale_secret" ]]; then
        rm -- "$stale_secret"
    elif [[ -f "$stale_secret" ]]; then
        rm -- "$stale_secret"
    elif [[ -e "$stale_secret" ]]; then
        echo "Refusing to remove unexpected AList credential path: $stale_secret" >&2
        exit 1
    fi
done
remaining_images="$(docker image ls --format '{{.Repository}}:{{.Tag}}' | awk 'tolower($0) ~ /alist/')"
if [[ -n "$remaining_images" ]]; then
    echo "AList-tagged images remain, possibly because another container uses them:" >&2
    printf '%s\n' "$remaining_images" >&2
    exit 1
fi
for retained_dir in "$ROOT/alist/data" "$ROOT/alist/files"; do
    if [[ ! -d "$retained_dir" ]]; then
        echo "Expected retained AList data directory is missing: $retained_dir" >&2
        exit 1
    fi
    du -sh "$retained_dir"
done
if docker network inspect alist_default >/dev/null 2>&1; then
    echo "AList Docker network still exists after retirement." >&2
    exit 1
fi
for stale_secret in "$ROOT/alist/.env" "$ROOT/alist/tokens.env"; do
    if [[ -e "$stale_secret" || -L "$stale_secret" ]]; then
        echo "AList credential file remains after retirement: $stale_secret" >&2
        exit 1
    fi
done
echo "AList is stopped and unreachable; legacy data directories remain on disk."
