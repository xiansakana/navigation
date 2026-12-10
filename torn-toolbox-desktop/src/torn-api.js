import { API_DELAY_MS, RATE_LIMIT_RETRIES, WEAV3R_MARKETPLACE_URL, sleep, toNumber } from './utils.js';

// Installed only by the unified worker. Standalone desktop servers keep their existing client.
let workerRequest, workerBazaar, workerSignal;
export function installWorkerApi(request, bazaar, signal) { workerRequest = request; workerBazaar = bazaar; workerSignal = signal; }

function isRateLimitError(data) {
    if (!data || !data.error) return false;
    return data.error.code === 5 || String(data.error.error || '').toLowerCase().includes('too many');
}

function apiErrorMessage(data) {
    if (!data || !data.error) return 'API 返回错误';
    return typeof data.error === 'object' ? (data.error.error || 'API 返回错误') : String(data.error);
}

export async function fetchJsonWithRetry(url, onWait, options = {}) {
    const parsedUrl = new URL(url);
    if (parsedUrl.origin !== 'https://api.torn.com' || parsedUrl.username || parsedUrl.password) throw new Error('Torn API 地址无效');
    const { fetchImpl = fetch, ...requestOptions } = options;
    const signal = workerSignal && options.signal ? AbortSignal.any([workerSignal, options.signal]) : options.signal || workerSignal;
    if (workerRequest) {
        const parsed = parsedUrl, key = parsed.searchParams.get('key');
        parsed.searchParams.delete('key');
        for (let attempt = 0; ; attempt++) {
            try { return await workerRequest(parsed.href, key, signal, { scope: 'legacy-toolbox', spacingMs: 2000, onQueueWait: requestOptions.onQueueWait }); }
            catch (error) {
                if (signal?.aborted) throw error;
                const limited = error.apiCode === 5 || error.rateLimited;
                if (limited && options.deferRateLimit) throw error;
                if (attempt >= 3 || (!limited && !error.transient)) throw error;
                const ms = limited ? Math.max(65000 * 2 ** attempt, error.retryAfterMs || 0) : 10000 * 2 ** attempt;
                onWait?.(ms, attempt + 1);
                const { setTimeout } = await import('node:timers/promises');
                await setTimeout(ms, undefined, { signal });
            }
        }
    }
    var attempt = 0;
    while (true) {
        signal?.throwIfAborted();
        var resp = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.any([signal || new AbortController().signal, AbortSignal.timeout(15000)]) });
        var data = await resp.json();
        if (isRateLimitError(data)) {
            attempt++;
            if (attempt > RATE_LIMIT_RETRIES) throw new Error(apiErrorMessage(data));
            var waitMs = 5000 * attempt;
            if (onWait) onWait(waitMs, attempt);
            const { setTimeout } = await import('node:timers/promises');
            await setTimeout(waitMs, undefined, { signal });
            continue;
        }
        if (data.error) {
            const error = new Error(apiErrorMessage(data));
            error.apiCode = data.error.code;
            throw error;
        }
        return data;
    }
}

export async function fetchItems(apiKey) {
    var data = await fetchJsonWithRetry(
        'https://api.torn.com/v2/torn/items?key=' + encodeURIComponent(apiKey)
    );
    return data.items || {};
}

export async function fetchUserBazaar(apiKey, options = {}) {
    const endpoint = 'https://api.torn.com/v2/user/bazaar';
    const listings = new Map();
    for (let offset = 0, page = 0; page < 100; page++) {
        const data = await fetchJsonWithRetry(
            endpoint + '?key=' + encodeURIComponent(apiKey) + '&limit=100&offset=' + offset,
            undefined, options
        );
        const bazaar = data.bazaar;
        const items = Array.isArray(bazaar) ? bazaar : bazaar?.items;
        if (!Array.isArray(items)) throw new Error('个人巴扎挂单数据无效');
        for (const row of items) {
            const id = Number(row?.id ?? row?.ID);
            if (!Number.isSafeInteger(id) || id <= 0) throw new Error('个人巴扎物品 ID 无效');
            // Unique items can have a null group price and a price per UID.
            const prices = Array.isArray(row.uids) && row.uids.length ? row.uids.map(item => item.price) : [row.price];
            for (const price of prices) {
                if (!Number.isSafeInteger(Number(price)) || Number(price) <= 0) continue;
                listings.set(id + ':' + Number(price), { ...row, id, price: Number(price) });
            }
        }
        const next = data._metadata?.links?.next;
        if (!next) return [...listings.values()];
        const url = new URL(next, endpoint);
        const nextOffset = Number(url.searchParams.get('offset'));
        if (url.origin + url.pathname !== endpoint || !Number.isSafeInteger(nextOffset) || nextOffset <= offset) {
            throw new Error('个人巴扎分页地址无效');
        }
        offset = nextOffset;
    }
    throw new Error('个人巴扎分页超过安全上限');
}

export async function fetchUserItemMarket(apiKey, options = {}) {
    var all = [], offset = 0, limit = 100;
    const pages = new Set();
    while (true) {
        var url = 'https://api.torn.com/v2/user/itemmarket?key=' + encodeURIComponent(apiKey)
            + '&limit=' + limit + '&offset=' + offset;
        var data = await fetchJsonWithRetry(url, undefined, options);
        var rows = data.itemmarket || [];
        if (!Array.isArray(rows)) throw new Error('个人市场挂单数据无效');
        const signature = JSON.stringify(rows.map(row => row.id));
        if (rows.length && pages.has(signature)) throw new Error('个人市场分页重复，已中止本轮扫描');
        pages.add(signature);
        if (pages.size > 100) throw new Error('个人市场分页超过安全上限');
        all = all.concat(rows);
        if (rows.length < limit) break;
        offset += limit;
        await sleep(API_DELAY_MS);
    }
    return all;
}

export async function fetchMyPlayerId(apiKey, cache, options = {}) {
    if (cache.playerId) return cache.playerId;
    var data = await fetchJsonWithRetry(
        'https://api.torn.com/v2/user/basic?key=' + encodeURIComponent(apiKey), undefined, options
    );
    var id = toNumber(data.player_id || (data.profile && data.profile.id));
    if (!id) throw new Error('无法获取玩家 ID');
    cache.playerId = id;
    return id;
}

export async function fetchWeav3rBazaarLowest(itemId, myPlayerId, cache, options = {}) {
    if (cache[itemId] !== undefined) return cache[itemId];
    var resp = workerBazaar ? null : await fetch(WEAV3R_MARKETPLACE_URL + itemId + '?limit=100', {
        headers: { Accept: 'application/json' }, signal: AbortSignal.any([options.signal || new AbortController().signal, AbortSignal.timeout(15000)])
    });
    if (resp && !resp.ok) throw new Error('Weav3r 巴扎 API 请求失败 (' + resp.status + ')');
    var data = workerBazaar ? { listings: await workerBazaar(itemId, options.signal && workerSignal ? AbortSignal.any([options.signal, workerSignal]) : options.signal || workerSignal) } : await resp.json();
    var listings = data.listings || [];
    var best = null;
    listings.forEach(function(row) {
        if (myPlayerId && toNumber(row.player_id) === myPlayerId) return;
        var price = toNumber(row.price);
        if (!price) return;
        if (!best || price < best.price) {
            best = {
                price: price,
                quantity: row.quantity ?? null,
                playerId: toNumber(row.player_id),
                playerName: row.player_name || '未知'
            };
        }
    });
    cache[itemId] = best;
    return best;
}

// Stackable market rows are anonymous price/quantity aggregates, not seller rows.
// Reconcile against every own listing of this item, including lower-priced lots.
export function marketLowestCompetitor(rows, ownRows = [], metadata = {}) {
    const ownUids = new Set(), ownAmounts = new Map();
    for (const row of ownRows) {
        const uid = row.item?.uid;
        if (uid != null && String(uid) !== '0') ownUids.add(String(uid));
        else {
            const price = toNumber(row.price), amount = toNumber(row.amount);
            if (price > 0 && amount > 0) ownAmounts.set(price, (ownAmounts.get(price) || 0) + amount);
        }
    }
    const totals = new Map();
    for (const row of rows) if (row.item_details?.uid == null && Number.isSafeInteger(toNumber(row.amount)) && toNumber(row.amount) > 0) totals.set(toNumber(row.price), (totals.get(toNumber(row.price)) || 0) + toNumber(row.amount));
    const coveredOwnListings = ownRows.filter(own => {
        const uid = own.item?.uid, price = toNumber(own.price);
        return uid != null && String(uid) !== '0'
            ? rows.some(row => row.item_details?.uid != null && String(row.item_details.uid) === String(uid) && toNumber(row.price) === price)
            : ownAmounts.has(price) && (totals.get(price) || 0) >= ownAmounts.get(price);
    }).map(row => String(row.id));
    let best = null;
    for (const row of rows) {
        const price = toNumber(row.price), uid = row.item_details?.uid;
        if (!Number.isSafeInteger(price) || price <= 0 || uid != null && ownUids.has(String(uid))) continue;
        let quantity = row.amount == null ? null : toNumber(row.amount);
        if (quantity !== null && (!Number.isSafeInteger(quantity) || quantity <= 0)) continue;
        if (uid == null && ownAmounts.has(price)) {
            // Consume the budget once across all public rows at the same price.
            // Unknown public quantities cannot prove that competitors remain.
            if (quantity === null) continue;
            const own = Math.min(quantity, ownAmounts.get(price));
            ownAmounts.set(price, ownAmounts.get(price) - own); quantity -= own;
            if (quantity <= 0) continue;
        }
        if (!best || price < best.price) best = { price, quantity };
        else if (price === best.price) best.quantity = best.quantity === null || quantity === null ? null : best.quantity + quantity;
    }
    return best && { ...best, coveredOwnListings, cacheTimestamp: Number.isSafeInteger(metadata.cache_timestamp) ? metadata.cache_timestamp : null, cacheDelay: Number(metadata.cache_delay) || 0 };
}
export async function fetchMarketLowestListing(apiKey, itemId, cache, ownRows = [], options = {}) {
    if (cache[itemId] !== undefined) return cache[itemId];
    var data = await fetchJsonWithRetry(
        'https://api.torn.com/v2/market/' + itemId + '/itemmarket?key=' + encodeURIComponent(apiKey) + '&limit=100&sort=ASC', undefined, options
    );
    if (!Array.isArray(data.itemmarket?.listings)) throw new Error('市场挂单数据无效');
    const lowest = marketLowestCompetitor(data.itemmarket.listings, ownRows, data.itemmarket);
    cache[itemId] = lowest;
    return lowest;
}

export async function fetchCompanyApplications(apiKey) {
    var data = await fetchJsonWithRetry(
        'https://api.torn.com/company/?selections=applications&key=' + encodeURIComponent(apiKey)
    );
    return data.applications || {};
}
