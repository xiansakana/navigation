<script setup>
const props = defineProps({
  services: { type: Array, required: true },
  hasServices: { type: Boolean, required: true },
  attention: { type: Object, default: () => ({}) },
  pinned: { type: Array, default: () => [] },
  togglePin: { type: Function, default: () => {} }
});

function serviceKey(service) {
  return String(service.serviceId || service.id || service.path || service.url || service.title || '');
}

function isPinned(service) {
  return props.pinned.includes(serviceKey(service));
}

function serviceLink(service) {
  const target = service.path || service.url;
  if (!target) return '#';
  try {
    const url = new URL(target, location.href);
    if (['http:', 'https:'].includes(url.protocol)) return url.href;
  } catch {
    // Keep cards with no navigable target on the current page.
  }
  return '#';
}
</script>

<template>
  <article v-for="service in services" :key="service.id" class="service-card" :class="{ 'service-card--pinned': isPinned(service) }">
    <button type="button" class="service-pin" :aria-pressed="isPinned(service) ? 'true' : 'false'"
            :aria-label="isPinned(service) ? '取消置顶 ' + service.title : '置顶 ' + service.title"
            :title="isPinned(service) ? '取消置顶' : '置顶常用'" @click="togglePin(service)">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5M9 3h6l1 7 3 3H5l3-3 1-7Z"/></svg>
    </button>
    <a class="service-card-link" :href="serviceLink(service)" :target="service.newTab ? '_blank' : undefined"
       :rel="service.newTab ? 'noopener noreferrer' : undefined">
      <span class="icon" aria-hidden="true">{{ service.icon || '📦' }}</span>
      <h2>{{ service.title }}</h2>
      <p>{{ service.description || '' }}</p>
      <p v-if="attention[service.serviceId]" class="service-attention" role="status">{{ attention[service.serviceId] }}</p>
      <span class="tag">{{ ['proxy', 'hub'].includes(service.type) ? '内置' : '外链' }}</span>
    </a>
    <span class="service-go" aria-hidden="true">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M7 7h10v10"/></svg>
    </span>
  </article>
  <p v-if="!services.length" class="service-empty">
    {{ hasServices ? '没有找到匹配的服务，请尝试其他关键词或分类。' : '当前账号暂无可访问的服务。' }}
  </p>
</template>
