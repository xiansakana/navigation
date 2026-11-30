#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
ROOT="$(cd .. && pwd -P)"
source "$ROOT/scripts/navigation-node-env.sh"
load_navigation_node
gateway_node="${NAVIGATION_NODE:-node}"
read -r gateway container_ip < <(docker inspect --format '{{with index .NetworkSettings.Networks "siyuan_default"}}{{.Gateway}} {{.IPAddress}}{{end}}' siyuan)
NAVIGATION_SIYUAN_GEMINI_PROXY_URL="$("$gateway_node" --input-type=module -e 'import { geminiServerConfig } from "../portal/src/knowledge-gemini-config.js"; const { proxyUrl } = geminiServerConfig(); if (typeof proxyUrl !== "string" || !proxyUrl) process.exit(1); process.stdout.write(proxyUrl);')"
export NAVIGATION_SIYUAN_GEMINI_PROXY_URL
exec setpriv --reuid navigation-gemini --regid navigation-gemini --clear-groups "$gateway_node" gemini-gateway.mjs "$gateway" "$container_ip"
