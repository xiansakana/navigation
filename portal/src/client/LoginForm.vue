<script setup>
import { computed, onMounted, ref } from 'vue';

const providers = ref([]);
const pending = ref(false);
const error = ref(new URLSearchParams(location.search).get('error') || '');
const oauthFactor = new URLSearchParams(location.search).get('factor') === '1';
const factorRequired = ref(oauthFactor);
const showPassword = ref(false);
const capsLock = ref(false);

const visibleProviders = computed(() => providers.value.filter(provider => ['github', 'google'].includes(provider?.id)));

onMounted(async () => {
  if (error.value) window.portalToast?.error(error.value);
  try {
    const response = await fetch('/api/oauth/providers', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const data = await response.json();
    if (Array.isArray(data.providers)) {
      providers.value = data.providers.filter(provider => ['github', 'google'].includes(provider?.id));
    }
  } catch {
    // The password form remains usable when provider discovery is unavailable.
  } finally {
    window.navigationSkeleton?.finish();
  }
});

function checkCapsLock(event) {
  if (event && typeof event.getModifierState === 'function') capsLock.value = event.getModifierState('CapsLock');
}

async function submit(event) {
  if (pending.value) return;
  const fields = new FormData(event.currentTarget);
  pending.value = true;
  error.value = '';
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(oauthFactor ? { oauthFactor: true, code: fields.get('code') } : {
        username: String(fields.get('username') || '').trim(), password: fields.get('password'), code: fields.get('code')
      })
    });
    const data = await response.json();
    if (data.factorRequired) factorRequired.value = true;
    if (!response.ok || !data.ok) throw new Error(data.error || '登录失败');
    location.href = '/';
  } catch (failure) {
    error.value = failure.message;
    window.portalToast?.error(error.value);
    pending.value = false;
  }
}
</script>

<template>
  <div id="oauth-buttons" class="oauth-buttons" :hidden="oauthFactor || !visibleProviders.length">
    <a v-for="provider in visibleProviders" :key="provider.id"
       :class="['btn', 'oauth-btn', 'oauth-btn--' + provider.id]"
       :href="'/api/oauth/' + provider.id + '/start'">
      <svg v-if="provider.id === 'github'" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .8a11.2 11.2 0 0 0-3.5 21.8c.5.1.7-.2.7-.5v-2c-2.9.6-3.6-1.4-3.6-1.4-.5-1.2-1.2-1.5-1.2-1.5-1-.7.1-.7.1-.7 1.1.1 1.6 1.1 1.6 1.1 1 1.7 2.5 1.2 3.2.9.1-.7.4-1.2.7-1.5-2.3-.3-4.8-1.2-4.8-5.2 0-1.1.4-2.1 1.1-2.8-.1-.3-.5-1.4.1-2.8 0 0 .9-.3 2.9 1.1a10 10 0 0 1 5.2 0c2-1.4 2.9-1.1 2.9-1.1.6 1.4.2 2.5.1 2.8.7.7 1.1 1.7 1.1 2.8 0 4-2.5 4.9-4.8 5.2.4.3.7 1 .7 2v2.9c0 .3.2.6.7.5A11.2 11.2 0 0 0 12 .8Z"/></svg>
      <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 10.2v3.6h5.1c-.2 1.3-1.5 3.8-5.1 3.8a5.6 5.6 0 0 1 0-11.2c1.8 0 3 .8 3.7 1.4l2.5-2.4A9.4 9.4 0 0 0 12 2.6a9.4 9.4 0 1 0 0 18.8c5.4 0 9-3.8 9-9.1 0-.6-.1-1.1-.2-1.5H12Z"/></svg>
      <span>使用 {{ provider.label }} 登录</span>
    </a>
  </div>
  <p id="oauth-divider" class="oauth-divider" :hidden="oauthFactor || !visibleProviders.length">或使用账号密码</p>
  <form id="login-form" :aria-busy="pending" @submit.prevent="submit">
    <template v-if="!oauthFactor">
      <label for="username">用户名</label>
      <input id="username" name="username" autocomplete="username" required>
      <label for="password">密码</label>
      <div class="login-field">
        <input id="password" name="password" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" required
               @keyup="checkCapsLock" @keydown="checkCapsLock" @blur="capsLock = false">
        <button type="button" class="login-password-toggle" :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                :aria-pressed="showPassword" :title="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">
          <svg v-if="!showPassword" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
          <svg v-else width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18M10.6 5.2A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.5 6.5C3.7 8.4 2 12 2 12s3.6 7 10 7c1.7 0 3.2-.5 4.5-1.2"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>
        </button>
      </div>
      <p class="login-capslock" role="status" :hidden="!capsLock">大写锁定已开启</p>
    </template>
    <template v-if="factorRequired">
      <label for="login-code">验证码或一次性恢复码</label>
      <input id="login-code" name="code" autocomplete="one-time-code" maxlength="32" required>
    </template>
    <button type="submit" class="btn primary" :disabled="pending">{{ pending ? '登录中…' : '登录' }}</button>
    <a v-if="oauthFactor" href="/login/">返回登录方式选择</a>
    <p id="error" class="error" role="alert" :hidden="!error">{{ error }}</p>
  </form>
</template>
