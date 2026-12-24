import { createApp, computed, ref, watchEffect, h } from 'vue';
import ServiceCatalog from './ServiceCatalog.vue';

const PIN_KEY = 'portal-pinned-services';
const FINANCE_RE = /stock-manage|qqq-dip|bookkeeping|stock|dip|quant|股票|持仓|量化|抄底|记账/i;
const TOOL_RE = /knowledge|codex|cloud|piclist|resource|torn|admin|mingli|siyuan|note|工具|知识库|命理|通知|云盘/i;
const CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'builtin', label: '内置应用' },
  { id: 'finance', label: '投资理财' },
  { id: 'tools', label: '效率工具' },
  { id: 'external', label: '外链' }
];

function serviceKey(service) {
  return String(service.serviceId || service.id || service.path || service.url || service.title || '');
}

function categoryOf(service) {
  const key = [service.serviceId, service.id, service.path, service.url, service.title].filter(Boolean).join(' ');
  const builtin = ['proxy', 'hub'].includes(service.type);
  if (!builtin) return 'external';
  if (FINANCE_RE.test(key)) return 'finance';
  if (TOOL_RE.test(key)) return 'tools';
  return 'builtin';
}

function loadPinned() {
  try {
    const raw = JSON.parse(localStorage.getItem(PIN_KEY) || '[]');
    return Array.isArray(raw) ? raw.map(String).slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function mountServiceCatalog(grid, search, status, services, filtersHost) {
  const keyword = ref(search.value);
  const attention = ref({});
  const category = ref('all');
  const pinned = ref(loadPinned());

  const counts = computed(() => {
    const term = keyword.value.trim().toLocaleLowerCase();
    const byKeyword = services.filter(service => (service.title + ' ' + (service.description || '')).toLocaleLowerCase().includes(term));
    const result = { all: byKeyword.length, builtin: 0, finance: 0, tools: 0, external: 0 };
    byKeyword.forEach(service => { const id = categoryOf(service); if (result[id] != null) result[id] += 1; });
    return result;
  });

  const visible = computed(() => {
    const term = keyword.value.trim().toLocaleLowerCase();
    const pinnedSet = new Set(pinned.value);
    return services
      .filter(service => {
        if (!(service.title + ' ' + (service.description || '')).toLocaleLowerCase().includes(term)) return false;
        return category.value === 'all' || categoryOf(service) === category.value;
      })
      .map((service, index) => ({ service, index, pinned: pinnedSet.has(serviceKey(service)) }))
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (a.index - b.index))
      .map(entry => entry.service);
  });

  function isPinned(service) {
    return pinned.value.includes(serviceKey(service));
  }

  function togglePin(service) {
    const key = serviceKey(service);
    const next = pinned.value.includes(key) ? pinned.value.filter(item => item !== key) : [key, ...pinned.value].slice(0, 12);
    pinned.value = next;
    try { localStorage.setItem(PIN_KEY, JSON.stringify(next)); } catch { /* storage may be unavailable */ }
  }

  const filters = filtersHost || document.getElementById('service-filters');
  const app = createApp({
    setup() {
      watchEffect(() => {
        status.textContent = '显示 ' + visible.value.length + ' 项服务' + (category.value === 'all' ? '' : ' · ' + ((CATEGORIES.find(item => item.id === category.value) || {}).label || ''));
      });
      return () => h('div', { class: 'service-filters-inner' }, filters
        ? CATEGORIES.map(item => h('button', {
            key: item.id, type: 'button',
            class: ['service-filter', category.value === item.id ? 'active' : ''],
            'aria-pressed': category.value === item.id ? 'true' : 'false',
            onClick: () => { category.value = item.id; }
          }, [
            h('span', item.label),
            h('span', { class: 'service-filter-count' }, String(counts.value[item.id] ?? 0))
          ]))
        : []);
    }
  });

  if (filters) app.mount(filters);
  const catalogApp = createApp({
    setup() {
      return () => h(ServiceCatalog, {
        services: visible.value,
        hasServices: services.length > 0,
        attention: attention.value,
        pinned: pinned.value,
        togglePin
      });
    }
  });
  catalogApp.mount(grid);
  search.addEventListener('input', () => { keyword.value = search.value; });
  return updates => { attention.value = { ...attention.value, ...updates }; };
}
