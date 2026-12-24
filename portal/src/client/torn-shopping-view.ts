import { createApp, h, shallowRef } from 'vue';

export interface ShoppingResultRow {
  name?: string;
  itemId?: number | string;
  source?: string;
  error?: string;
  matches?: number;
}

export interface ShoppingHistoryRow {
  name: string;
  link: string;
  source: string;
  price: number;
  quantity: number;
  detectedAt: number;
}

const sourceLabel = (value?: string) => value === 'market' ? '市场' : '巴扎';
const sourceClass = (value?: string) => value === 'market' ? 'shopping-badge shopping-badge--market' : 'shopping-badge shopping-badge--bazaar';

function formatTime(epochSeconds: number) {
  const date = new Date(epochSeconds * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function mountShoppingView(hosts: { results: HTMLElement; history: HTMLElement }) {
  const results = shallowRef<ShoppingResultRow[]>([]);
  const history = shallowRef<ShoppingHistoryRow[]>([]);

  const resultApp = createApp(() => h('div', { class: 'shopping-result-list' }, results.value.length
    ? results.value.map((row, index) => {
        const failed = !!row.error;
        const title = row.name || ('物品 #' + (row.itemId ?? index));
        return h('article', { key: String(row.itemId ?? index), class: ['shopping-result', failed ? 'is-error' : null] }, [
          h('div', { class: 'shopping-result-main' }, [
            h('strong', { title }, title),
            h('span', { class: sourceClass(row.source) }, sourceLabel(row.source))
          ]),
          h('span', { class: ['shopping-result-hits', failed ? 'pill pill--bad' : 'pill pill--ok'] },
            failed ? '查询异常' : '发现 ' + (row.matches ?? 0) + ' 条低价'),
          failed ? h('p', { class: 'shopping-result-error' }, row.error) : null
        ]);
      })
    : [h('p', { class: 'shopping-empty' }, '暂无符合阈值的低价结果；启动后每轮结果会显示在这里。')]));
  resultApp.mount(hosts.results);

  const historyApp = createApp(() => h('div', { class: 'shopping-history' }, history.value.length
    ? history.value.map((row, index) => h('article', { key: row.detectedAt + ':' + index, class: 'shopping-history-row' }, [
        h('div', { class: 'shopping-history-main' }, [
          h('a', { href: row.link, target: '_blank', rel: 'noopener noreferrer', class: 'shopping-history-name' }, row.name),
          h('span', { class: sourceClass(row.source) }, sourceLabel(row.source)),
          h('span', { class: 'shopping-history-price' }, '$' + row.price + ' × ' + row.quantity)
        ]),
        h('time', { class: 'shopping-history-time', datetime: new Date(row.detectedAt * 1000).toISOString() }, formatTime(row.detectedAt))
      ]))
    : [h('p', { class: 'shopping-empty' }, '还没有低价记录。')]));
  historyApp.mount(hosts.history);

  return {
    renderResults(next: ShoppingResultRow[]) { results.value = next; },
    renderHistory(next: ShoppingHistoryRow[]) { history.value = next; },
    dispose() { resultApp.unmount(); historyApp.unmount(); }
  };
}
