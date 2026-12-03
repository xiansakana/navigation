import { parseQqMentions } from './qq-mentions.js';
import { isIP } from 'node:net';

/**
 * NapCat OneBot 11 HTTP 客户端
 * @see https://napneko.github.io/onebot/api
 * @see https://napneko.github.io/develop/api
 */

function buildHeaders(accessToken) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
    return headers;
}

export function normalizeNapcatBaseUrl(baseUrl) {
    if (typeof baseUrl !== 'string') throw new Error('NapCat 地址无效');
    let base;
    try { base = new URL(baseUrl); } catch { throw new Error('NapCat 地址无效'); }
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
        throw new Error('NapCat 地址无效');
    }
    const hostname = base.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const loopback = hostname === 'localhost' || hostname === '::1'
        || isIP(hostname) === 4 && Number(hostname.split('.')[0]) === 127;
    if (!loopback) throw new Error('NapCat 地址必须指向本机');
    return base.href;
}

export function napcatActionUrl(baseUrl, action) {
    if (typeof action !== 'string' || !/^[a-z0-9_]+$/i.test(action)) throw new Error('NapCat 操作无效');
    const base = new URL(normalizeNapcatBaseUrl(baseUrl));
    base.pathname = base.pathname.replace(/\/+$/, '') + '/' + action;
    return base.href;
}

export async function callNapCat(baseUrl, accessToken, action, params, { signal, timeout = 15000, maxResponseBytes, fetchImpl = fetch } = {}) {
    const url = napcatActionUrl(baseUrl, action);
    const resp = await fetchImpl(url, {
        method: 'POST',
        headers: buildHeaders(accessToken),
        body: JSON.stringify(params),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
    });

    let data, raw;
    if (maxResponseBytes) {
        const reader = resp.body.getReader(), chunks = []; let size = 0;
        try {
            for (;;) {
                const part = await reader.read(); if (part.done) break;
                size += part.value.byteLength;
                if (size > maxResponseBytes) { await reader.cancel(); throw new Error('NapCat 文件响应超过大小限制'); }
                chunks.push(Buffer.from(part.value));
            }
        } finally { reader.releaseLock(); }
        raw = Buffer.concat(chunks).toString('utf8');
    } else raw = await resp.text();
    try { data = JSON.parse(raw); } catch { data = { raw }; }

    if (!resp.ok) {
        const msg = data.message || data.wording || data.raw || resp.statusText;
        throw new Error('NapCat ' + action + ' 失败 (' + resp.status + '): ' + msg);
    }

    if (data.status === 'failed' || data.retcode !== undefined && data.retcode !== 0) {
        throw new Error('NapCat ' + action + ' 返回错误: ' + (data.message || data.wording || JSON.stringify(data)));
    }

    return data;
}

export async function sendPrivateMsg(baseUrl, accessToken, userId, message) {
    return callNapCat(baseUrl, accessToken, 'send_private_msg', {
        user_id: String(userId),
        message: sanitizeOutgoingText(message)
    });
}

export async function sendGroupMsg(baseUrl, accessToken, groupId, message, atUserId) {
    var payload = {
        group_id: String(groupId),
        message: buildGroupMessage(message, atUserId)
    };
    return callNapCat(baseUrl, accessToken, 'send_group_msg', payload);
}

function sanitizeOutgoingText(text) {
    // NapCat 在解析消息时会将 $1、$2 等当作 CQ 反向引用吞掉
    return String(text).replace(/\$/g, '\uFF04');
}

function buildGroupMessage(text, atUserId) {
    var content = sanitizeOutgoingText(text);
    var mentions = parseQqMentions(atUserId);
    if (!mentions.length) return content;
    return [
        ...mentions.map(function(qq) { return { type: 'at', data: { qq: qq } }; }),
        { type: 'text', data: { text: ' ' + content } }
    ];
}

export async function sendMessage(napcatConfig, target, message) {
    const baseUrl = napcatConfig.baseUrl;
    const accessToken = napcatConfig.accessToken || '';

    if (target.type === 'group') {
        if (!target.groupId) throw new Error('发送群消息需要 groupId');
        return sendGroupMsg(baseUrl, accessToken, target.groupId, message, target.atUserId);
    }

    if (!target.userId) throw new Error('发送私聊需要 userId');
    return sendPrivateMsg(baseUrl, accessToken, target.userId, message);
}

export async function getLoginInfo(baseUrl, accessToken) {
    return callNapCat(baseUrl, accessToken, 'get_login_info', {});
}

export async function getStatus(baseUrl, accessToken) {
    return callNapCat(baseUrl, accessToken, 'get_status', {});
}
