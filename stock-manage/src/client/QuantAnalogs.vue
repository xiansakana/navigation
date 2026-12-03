<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue';
import { formatNumber, formatPercent, sourceLabel } from './quant-views';

const props = defineProps<{ symbol: string }>();
const asOf = ref('');
const result = ref<any>(null);
const error = ref('');
const busy = ref(false);
const host = ref<HTMLElement | null>(null);
const selected = ref(0);
let chart: any;

function draw(index: number) {
  selected.value = index;
  if (!host.value || !result.value?.samples.length) return;
  const echarts = (globalThis as any).echarts;
  if (!echarts) return;
  chart ||= echarts.init(host.value);
  const sample = result.value.samples[index];
  chart.setOption({
    grid: { left: 58, right: 20, top: 22, bottom: 38 },
    tooltip: { trigger: 'axis', valueFormatter: (value: number) => formatPercent(value, true) },
    xAxis: { type: 'category', data: result.value.target.map((_: number, i: number) => i + 1) },
    yAxis: { type: 'value', axisLabel: { formatter: (value: number) => formatPercent(value, true) } },
    series: [
      { name: '基准窗口', type: 'line', data: result.value.target, showSymbol: false },
      { name: `${sample.start} 至 ${sample.end}`, type: 'line', data: sample.curve, showSymbol: false }
    ]
  }, true);
}

async function load() {
  busy.value = true;
  error.value = '';
  chart?.dispose();
  chart = null;
  result.value = null;
  try {
    const query = asOf.value ? `?asOf=${encodeURIComponent(asOf.value)}` : '';
    const response = await fetch(`../api/quant/analogs/${encodeURIComponent(props.symbol)}${query}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '历史相似走势暂不可用');
    result.value = data;
    await nextTick();
    draw(0);
  } catch (reason: any) {
    error.value = reason.message;
  } finally {
    busy.value = false;
  }
}

onBeforeUnmount(() => chart?.dispose());
</script>

<template>
  <section class="quant-analogs">
    <form class="quant-kline-toolbar" @submit.prevent="load">
      <label>基准日期 <input v-model="asOf" type="date" min="1990-01-01"></label>
      <button type="submit" class="btn primary" :disabled="busy">{{ busy ? '搜索中…' : '查找相似走势' }}</button>
      <span>日期留空时使用最近已完成日线。窗口固定为 20 个交易日。</span>
    </form>
    <p v-if="error" class="quant-error" role="alert">{{ error }}</p>
    <template v-if="result">
      <p>基准截止 {{ result.asOf || '—' }} · {{ sourceLabel(result.source) }} · {{ result.samples.length }} 个样本</p>
      <p v-if="!result.samples.length">可用历史中没有满足条件的非重叠样本。</p>
      <template v-else>
        <div ref="host" class="quant-analog-chart" aria-label="基准与选中样本的累计收益对比"></div>
        <div class="quant-table-wrap">
          <table class="quant-table"><thead><tr><th>样本区间</th><th>相似度</th><th>后 5 日</th><th>后 14 日</th><th>后 30 日</th></tr></thead>
            <tbody><tr v-for="(sample, i) in result.samples" :key="sample.end">
              <td><button class="btn link" type="button" :aria-pressed="selected === i" @click="draw(Number(i))">{{ sample.start }} 至 {{ sample.end }}</button></td>
              <td>{{ formatNumber(sample.similarity, 3) }}</td>
              <td v-for="(change, j) in sample.forward" :key="j">{{ formatPercent(change, true) }}</td>
            </tr></tbody>
          </table>
          <table class="quant-table"><thead><tr><th>样本后续收益</th><th>第 25 百分位</th><th>中位数</th><th>第 75 百分位</th></tr></thead>
            <tbody><tr v-for="item in result.outcomes" :key="item.days"><td>{{ item.days }} 个交易日</td><td>{{ formatPercent(item.p25, true) }}</td><td>{{ formatPercent(item.median, true) }}</td><td>{{ formatPercent(item.p75, true) }}</td></tr></tbody>
          </table>
        </div>
      </template>
    </template>
  </section>
</template>
