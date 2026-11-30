#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
if [[ "$root" == /opt/navigation ]] && id navigation-torn >/dev/null 2>&1; then
    setfacl -RP -m u:navigation-torn:r-X "$root/portal/node_modules"
fi
