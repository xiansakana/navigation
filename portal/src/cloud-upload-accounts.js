import QRCode from 'qrcode';
import { create115Client, create115Login } from './cloud-upload-115.js';
import { baiduAuthorizeUrl, createBaiduClient, exchangeBaiduCode } from './cloud-upload-baidu.js';
import { createOpenListGatewayClient, openListGatewayConfig, probeOpenListMount } from './cloud-upload-openlist.js';
import {
  PROVIDERS, cloudUploadPrefs, mutateCloudUploadPrefs, providerName, sealAccount, unsealAccount
} from './cloud-upload-store.js';

const sessions = new Map();
const MAX_SESSIONS = 2000;

export function cloudUploadSettings(config = {}) {
  const raw = config.cloudUpload || {};
  return {
    '115': { clientId: process.env.CLOUD_UPLOAD_115_CLIENT_ID || raw['115']?.clientId || '' },
    baidu: {
      appKey: process.env.CLOUD_UPLOAD_BAIDU_APP_KEY || raw.baidu?.appKey || '',
      secretKey: process.env.CLOUD_UPLOAD_BAIDU_APP_SECRET || raw.baidu?.secretKey || '',
      redirectUri: process.env.CLOUD_UPLOAD_BAIDU_REDIRECT_URI || raw.baidu?.redirectUri || 'oob'
    }
  };
}

function publicAccount(provider, record, gateway = null) {
  const gatewayConfigured = !!gateway;
  const gatewayError = gateway && gateway.available === false ? gateway.error : '';
  if (!record?.cipher && gateway?.available) {
    return {
      provider, name: PROVIDERS[provider].name, bound: true, status: 'connected',
      account: provider === '115' ? '知识库 115 网关' : 'OpenList 百度网关',
      error: '', updatedAt: 0, expiresAt: 0, source: 'gateway', canUnbind: false,
      rootPath: gateway.rootPath, mountPath: gateway.mountPath, defaultPath: gateway.defaultPath || '/',
      gatewayConfigured, gatewayError: ''
    };
  }
  return {
    provider, name: PROVIDERS[provider].name,
    bound: !!record?.cipher, status: record?.status || 'unbound', account: record?.name || '',
    error: record?.error || '', updatedAt: record?.updatedAt || 0, expiresAt: record?.expiresAt || 0,
    source: 'account', canUnbind: true, rootPath: '', mountPath: '', defaultPath: '/', gatewayConfigured, gatewayError
  };
}

/**
 * Per-user cloud drive bindings. Tokens are sealed with an AES-GCM key held on the
 * server; the browser only ever sees binding state and the account nickname.
 */
export function cloudUploadAccounts(identity, config = {}, { fetcher = fetch, clock = Date.now, qr = qrImage } = {}) {
  const settings = cloudUploadSettings(config);

  async function preferences(uid) {
    return cloudUploadPrefs(await identity.load(config), uid);
  }

  // Returns the gateway state for a provider. Baidu additionally probes its
  // OpenList mount so an unconfigured storage never looks like a working binding.
  async function gateway(uid, provider) {
    const reused = openListGatewayConfig(uid, provider, config);
    if (!reused) return null;
    if (provider === '115') return { ...reused, available: true, error: '' };
    const probe = await probeOpenListMount(reused, { fetchImpl: fetcher });
    return { ...reused, available: probe.ok, error: probe.ok ? '' : 'OpenList 尚未挂载百度网盘（' + reused.mountPath + '），请先在 OpenList 添加 BaiduNetdisk 存储' };
  }

  function save(uid, provider, tokens, patch = {}, { create = false } = {}) {
    return mutateCloudUploadPrefs(identity, config, uid, prefs => {
      const previous = prefs.accounts[provider];
      // Refreshing tokens must never resurrect a binding removed meanwhile; a QR
      // login, however, creates the record.
      if (!previous && !create) return prefs;
      prefs.accounts[provider] = { ...(previous || {}), ...patch, cipher: sealAccount(uid, provider, tokens),
        expiresAt: Number(tokens.expiresAt || 0), updatedAt: clock(), status: 'connected', error: '' };
      return prefs;
    });
  }

  async function client(uid, provider) {
    providerName(provider);
    const account = (await preferences(uid)).accounts[provider];
    if (!account?.cipher) {
      // Reuse an already-authorized OpenList mount instead of asking for a second
      // provider authorization. Token renewal stays inside OpenList.
      const reused = await gateway(uid, provider);
      if (reused) {
        if (!reused.available) throw Object.assign(new Error(reused.error), { status: 409 });
        return createOpenListGatewayClient({ config: reused, fetchImpl: fetcher });
      }
      throw Object.assign(new Error('请先绑定' + PROVIDERS[provider].name), { status: 409 });
    }
    const tokens = unsealAccount(uid, provider, account.cipher);
    // 115/Baidu rotate refresh tokens on every refresh: a failed persist must fail
    // the operation instead of silently leaving an unusable binding behind.
    const saveTokens = next => save(uid, provider, next, { name: account.name });
    return provider === '115'
      ? create115Client({ tokens, fetcher, clock, saveTokens })
      : createBaiduClient({ tokens, appKey: settings.baidu.appKey, secretKey: settings.baidu.secretKey, fetcher, clock, saveTokens });
  }

  return {
    settings,
    async list(uid) {
      const prefs = await preferences(uid);
      const gateways = { '115': await gateway(uid, '115'), baidu: await gateway(uid, 'baidu') };
      return Object.keys(PROVIDERS).map(provider => ({
        ...publicAccount(provider, prefs.accounts[provider], gateways[provider]),
        appReady: provider === '115'
          ? !!(settings['115'].clientId || gateways['115'])
          : !!(settings.baidu.appKey && settings.baidu.secretKey) || !!gateways.baidu
      }));
    },
    async status(uid, provider) {
      providerName(provider);
      return publicAccount(provider, (await preferences(uid)).accounts[provider], await gateway(uid, provider));
    },
    client,
    async loginStart(uid, provider) {
      providerName(provider);
      if (provider !== '115') return { authUrl: baiduAuthorizeUrl(settings.baidu) };
      for (const [key, value] of sessions) if (value.expiresAt < clock()) sessions.delete(key);
      if (sessions.size > MAX_SESSIONS) throw new Error('扫码请求过多，请稍后重试');
      const login = create115Login({ clientId: settings['115'].clientId, fetcher, clock });
      const started = await login.start();
      const session = { ...started, at: clock() };
      sessions.set(uid + ':115', session);
      return { qrImage: await qr(started.qrcode), expiresAt: started.expiresAt };
    },
    async loginPoll(uid, provider) {
      providerName(provider);
      if (provider !== '115') throw new Error('百度网盘请使用授权码绑定');
      const key = uid + ':115';
      const session = sessions.get(key);
      if (!session || session.expiresAt < clock()) { sessions.delete(key); return { status: 'expired' }; }
      const login = create115Login({ clientId: settings['115'].clientId, fetcher, clock });
      const result = await login.poll(session, session.verifier);
      if (result.status !== 'connected') {
        if (result.status === 'expired') sessions.delete(key);
        return { status: result.status };
      }
      sessions.delete(key);
      const probe = create115Client({ tokens: result.tokens, fetcher, clock });
      let name = '';
      try { name = (await probe.profile()).name; } catch { /* Binding still works without the nickname. */ }
      const account = await save(uid, '115', probe.tokens(), { name }, { create: true });
      return { status: 'connected', account: publicAccount('115', account.accounts['115']) };
    },
    // Manual binding: a refresh token is enough for 115 (refreshed before use) and
    // for Baidu when the server holds the matching AppKey/SecretKey.
    async saveToken(uid, provider, input = {}) {
      providerName(provider);
      const refreshToken = typeof input.refreshToken === 'string' ? input.refreshToken.trim() : '';
      if (refreshToken.length < 8 || refreshToken.length > 4096 || /[\u0000-\u0020\u007f]/.test(refreshToken)) throw new Error('刷新令牌格式无效');
      const tokens = { refreshToken, accessToken: '', expiresAt: 0 };
      const probe = provider === '115'
        ? create115Client({ tokens, fetcher, clock })
        : createBaiduClient({ tokens, appKey: settings.baidu.appKey, secretKey: settings.baidu.secretKey, fetcher, clock });
      // Validate before persisting; a bad token must not replace a working binding.
      const profile = await probe.profile();
      const latest = probe.tokens();
      const prefs = await mutateCloudUploadPrefs(identity, config, uid, current => {
        current.accounts[provider] = { cipher: sealAccount(uid, provider, latest), name: profile.name,
          status: 'connected', error: '', updatedAt: clock(), expiresAt: Number(latest.expiresAt || 0) };
        return current;
      });
      return publicAccount(provider, prefs.accounts[provider]);
    },
    async exchangeCode(uid, provider, code) {
      providerName(provider);
      if (provider !== 'baidu') throw new Error('仅百度网盘使用授权码绑定');
      const tokens = await exchangeBaiduCode(code, { ...settings.baidu, fetcher, clock });
      const probe = createBaiduClient({ tokens, appKey: settings.baidu.appKey, secretKey: settings.baidu.secretKey, fetcher, clock });
      const profile = await probe.profile();
      const prefs = await mutateCloudUploadPrefs(identity, config, uid, current => {
        current.accounts.baidu = { cipher: sealAccount(uid, 'baidu', tokens), name: profile.name,
          status: 'connected', error: '', updatedAt: clock(), expiresAt: Number(tokens.expiresAt || 0) };
        return current;
      });
      return publicAccount('baidu', prefs.accounts.baidu);
    },
    async unlink(uid, provider) {
      providerName(provider);
      sessions.delete(uid + ':' + provider);
      const prefs = await mutateCloudUploadPrefs(identity, config, uid, current => {
        delete current.accounts[provider];
        return current;
      });
      return publicAccount(provider, prefs.accounts[provider], await gateway(uid, provider));
    }
  };
}

async function qrImage(content) {
  return QRCode.toDataURL(content, { width: 240, margin: 2 });
}
