<script setup>
import { onMounted, ref } from 'vue';

const providers = ref([]);
const pending = ref(false);
const error = ref(new URLSearchParams(location.search).get('error') || '');
const oauthFactor = new URLSearchParams(location.search).get('factor') === '1';
const factorRequired = ref(oauthFactor);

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
  <div id="oauth-buttons" class="oauth-buttons" :hidden="oauthFactor || !providers.length">
    <a v-for="provider in providers" :key="provider.id"
       :class="['btn', 'oauth-btn', 'oauth-btn--' + provider.id]"
       :href="'/api/oauth/' + provider.id + '/start'">使用 {{ provider.label }} 登录</a>
  </div>
  <p id="oauth-divider" class="oauth-divider" :hidden="oauthFactor || !providers.length">或</p>
  <form id="login-form" :aria-busy="pending" @submit.prevent="submit">
    <template v-if="!oauthFactor">
      <label for="username">用户名</label>
      <input id="username" name="username" autocomplete="username" required>
      <label for="password">密码</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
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
