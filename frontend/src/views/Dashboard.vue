<template>
  <div>
    <div class="page-bar">
      <div class="page-head">
        <p class="eyebrow">运营统计</p>
        <h1>问答与使用情况</h1>
        <p>统计按当前生效的口径计算。普通用户看不到越权明细。</p>
      </div>
      <div class="toolbar">
        <div class="date-range">
          <UiDate v-model="from" aria-label="统计开始日期" placeholder="开始日期" />
          <span>至</span>
          <UiDate v-model="to" aria-label="统计结束日期" placeholder="结束日期" />
        </div>
        <UiSelect v-model="category" :options="categories" all-label="全部主题" aria-label="统计主题" />
        <button class="ghost" @click="load">刷新</button>
        <button class="primary" @click="download">导出</button>
      </div>
    </div>
    <div v-if="stats">
      <div class="stat-cards">
        <article class="stat-card"><div class="l">提问量</div><div class="n">{{ stats.summary.questions }}</div></article>
        <article class="stat-card"><div class="l">命中</div><div class="n">{{ stats.summary.hit }}</div></article>
        <article class="stat-card"><div class="l">命中率</div><div class="n">{{ pct(stats.summary.hitRate) }}</div></article>
        <article class="stat-card"><div class="l">可见知识条目</div><div class="n">{{ stats.coverage.activeItems }}</div></article>
      </div>
      <div class="chart-grid">
        <div class="chart-panel">
          <h4>每日提问量<span>按所选周期统计</span></h4>
          <div v-if="!stats.byDay.length" class="muted">这个周期还没有提问。</div>
          <div class="bars" aria-label="每日提问量">
            <div class="bar-row" v-for="row in stats.byDay" :key="row.day">
              <span>{{ row.day.slice(5) }}</span>
              <div class="bar"><i :style="{ width: width(row.questions) }"></i></div>
              <span>{{ row.questions }}</span>
            </div>
          </div>
        </div>
        <div class="chart-panel">
          <h4>结果构成</h4>
          <div class="top-list">
            <div class="top-item"><span class="q">低置信</span><span class="v">{{ stats.summary.lowConfidence }}</span></div>
            <div class="top-item"><span class="q">未查询到相关知识点</span><span class="v">{{ stats.summary.miss }}</span></div>
            <div class="top-item" v-if="stats.summary.denied !== undefined"><span class="q">越权拦截</span><span class="v">{{ stats.summary.denied }}</span></div>
            <div class="top-item"><span class="q">覆盖率 · 已引用 {{ stats.coverage.citedItems }} 条</span><span class="v">{{ pct(stats.coverage.rate) }}</span></div>
          </div>
        </div>
      </div>
      <div class="chart-grid" style="margin-top:16px">
        <div class="chart-panel">
          <h4>高频问题</h4>
          <div class="top-list">
            <div class="top-item" v-for="(row, index) in stats.hot" :key="row.question">
              <span class="rk" :class="{ top: index < 3 }">{{ index + 1 }}</span>
              <span class="q">{{ row.question }}</span>
              <span class="v">{{ row.count }}</span>
            </div>
            <div v-if="!stats.hot.length" class="muted">暂无</div>
          </div>
        </div>
        <div class="chart-panel">
          <h4>当前统计口径</h4>
          <p v-if="stats.definition"><span class="badge badge-accent">{{ stats.definition.code }} v{{ stats.definition.versionNo }}</span> 自 {{ stats.definition.effectiveFrom }} 生效</p>
          <p class="small">{{ stats.definition?.definition }}</p>
          <div class="note-box"><span v-for="rule in stats.rules" :key="rule">{{ rule }}<br /></span></div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { api, getToken } from '../api';
import { pct } from '../labels';
import UiDate from '../components/UiDate.vue';
import UiSelect from '../components/UiSelect.vue';

const stats = ref(null);
const categories = ref([]);
const from = ref('');
const to = ref('');
const category = ref('');

function width(value) {
  const max = Math.max(...stats.value.byDay.map((row) => row.questions), 1);
  return `${Math.max(6, (value / max) * 100)}%`;
}

async function load() {
  const query = new URLSearchParams({ from: from.value, to: to.value, category: category.value });
  stats.value = await api(`/api/stats?${query}`);
  const meta = await api('/api/meta');
  categories.value = meta.categories;
}

async function download() {
  const query = new URLSearchParams({ from: from.value, to: to.value, category: category.value });
  const response = await fetch(`/api/stats/export?${query}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'ikqa-stats.csv';
  link.click();
  URL.revokeObjectURL(url);
}

onMounted(load);
</script>
