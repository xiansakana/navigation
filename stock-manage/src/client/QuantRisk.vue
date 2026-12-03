<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { formatNumber, formatPercent } from './quant-views';

const props = defineProps<{ symbols: string[]; portfolioAllowed: boolean }>();
const scope = ref('watchlist');
const data = ref<any>(null);
const busy = ref(false);
const error = ref('');
const showAll = ref(false);
const crowded = computed(() => data.value?.pairs.filter((pair: any) => pair.crowded) || []);
const gaps = computed(() => data.value?.assets.filter((item: any) => item.bars <= data.value.sessions) || []);
let latestRequest = 0;

async function load() {
  const request = ++latestRequest;
  busy.value = true;
  error.value = '';
  data.value = null;
  try {
    const response = await fetch(`../api/quant/risk?scope=${scope.value}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '读取风险数据失败');
    if (request === latestRequest) data.value = result;
  } catch (reason: any) {
    if (request === latestRequest) error.value = reason.message;
  } finally {
    if (request === latestRequest) busy.value = false;
  }
}

onMounted(load);
watch([scope, () => scope.value === 'watchlist' ? props.symbols.join(',') : ''], load);
</script>

<template>
  <section class="quant-card">
    <div class="quant-card-head">
      <div><h2>风险雷达</h2><p>最近 30 个共同交易日收益 · 相关系数 ≥ 0.70 计为拥挤</p></div>
      <div class="quant-insight-note">
        <label v-if="portfolioAllowed">范围 <select v-model="scope"><option value="watchlist">已保存自选池</option><option value="portfolio">实盘美股持仓</option></select></label>
        <span v-else>已保存自选池</span>
        <button class="btn ghost" type="button" :disabled="busy" @click="load">刷新</button>
      </div>
    </div>
    <div v-if="busy || error" class="quant-empty" role="status">{{ busy ? '正在计算标的相关性…' : error }}</div>
    <template v-else-if="data">
      <div v-if="data.exposure" class="quant-insight-note">
        <span>按已报价美股市值计算占比 · 未报价 {{ data.exposure.unpriced }} 个 · 最多比较市值前 30 个</span>
        <span v-for="item in data.exposure.weights.slice(0, 5)" :key="item.symbol">{{ item.symbol }} {{ formatPercent(item.weight, true).replace('+', '') }}</span>
      </div>
      <p v-if="gaps.length" class="quant-insight-note">日线不足或不支持：{{ gaps.map((item: any) => item.symbol).join('、') }}</p>
      <p v-if="!data.pairs.length" class="quant-empty">当前范围至少需要两个标的才能计算相关性。</p>
      <template v-else>
        <div class="quant-insight-note">
          <span>高正相关 {{ crowded.length }} 对 · 可计算 {{ data.pairs.filter((pair: any) => pair.correlation !== null).length }} / {{ data.pairs.length }} 对</span>
          <label><input v-model="showAll" type="checkbox"> 显示全部标的对</label>
        </div>
        <div v-if="showAll || crowded.length" class="quant-table-wrap quant-risk-table">
          <table class="quant-table"><thead><tr><th>标的对</th><th>相关系数</th><th>共同收益样本</th><th>截止交易日</th></tr></thead>
            <tbody><tr v-for="pair in (showAll ? data.pairs : crowded)" :key="`${pair.left}/${pair.right}`">
              <td>{{ pair.left }} / {{ pair.right }}</td><td>{{ formatNumber(pair.correlation, 3) }}</td>
              <td>{{ pair.samples }} / {{ data.sessions }}</td><td>{{ pair.through || '—' }}</td>
            </tr></tbody>
          </table>
        </div>
      </template>
    </template>
  </section>
</template>
