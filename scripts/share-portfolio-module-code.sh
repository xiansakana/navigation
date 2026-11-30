#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
account="$1"
[[ "$account" =~ ^navigation-[a-z-]+$ && "$(id -u "$account")" != 0 ]]
setfacl -m "u:$account:--x" "$root/stock-manage" "$root/stock-manage/src" "$root/stock-manage/public" "$root/stock-manage/public/js"
setfacl -m "u:$account:r--" "$root/stock-manage/src/trades.js" "$root/stock-manage/src/date-formatters.js" \
    "$root/stock-manage/src/markets.js" "$root/stock-manage/src/hk-fund-nav.js" "$root/stock-manage/public/js/trade-asset-type.js"
