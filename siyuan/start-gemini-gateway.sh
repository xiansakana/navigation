#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
read -r gateway container_ip < <(docker inspect --format '{{with index .NetworkSettings.Networks "siyuan_default"}}{{.Gateway}} {{.IPAddress}}{{end}}' siyuan)
NAVIGATION_SIYUAN_GEMINI_PROXY_URL="$(node --input-type=module -e 'import { geminiServerConfig } from "../portal/src/knowledge-gemini-config.js"; const { proxyUrl } = geminiServerConfig(); if (typeof proxyUrl !== "string" || !proxyUrl) process.exit(1); process.stdout.write(proxyUrl);')"
export NAVIGATION_SIYUAN_GEMINI_PROXY_URL
exec setpriv --reuid navigation-gemini --regid navigation-gemini --clear-groups node gemini-gateway.mjs "$gateway" "$container_ip"
