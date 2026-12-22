<template>
  <div>
    <div class="page-head">
      <p class="eyebrow">分析汇报辅助支撑</p>
      <h1>生成分析汇报材料</h1>
      <p>每次生成都重新检索。已发布结论冻结，口径变了也不改旧页。</p>
    </div>
    <div>
      <form class="report-setup no-print" @submit.prevent="generate">
        <div class="field"><label>汇报主题</label><input v-model="topic" placeholder="根据已上传材料填写汇报主题" /></div>
        <div class="field"><label>业务时点</label><UiDate v-model="businessDate" aria-label="业务时点" /></div>
        <button class="btn-pill" type="submit" :disabled="generating || !topic.trim()">{{ generating ? '正在生成…' : '生成汇报材料' }}<svg class="ic ic-sm" aria-hidden="true"><use href="#i-chev" /></svg></button>
        <p class="field-help">数字和结论只来自当前库。依据不足时会提示，不会补数。</p>
      </form>
      <article v-if="current" class="report-out">
        <header>
          <div class="eyebrow">{{ current.body.org }}</div>
          <h2>{{ current.body.title }}</h2>
          <div class="small muted">业务时点 {{ current.body.businessDate }} · 生成于 {{ current.body.generatedAt }} · {{ current.body.author }}</div>
        </header>
        <p v-if="current.stale" class="risk">引用的材料版本已变化。这一页保持原样，需要的话请重新生成。</p>
        <pre class="chunk">{{ current.body.summary }}</pre>
        <div class="row-actions no-print" style="margin-top:12px">
          <button class="ghost" @click="print">打印</button>
          <button class="primary" v-if="!current.published" @click="publish(current)">发布为历史结论</button>
          <span v-else class="tag good">已冻结</span>
        </div>
      </article>
      <div class="grid two report-records no-print" style="margin-top:24px">
        <article class="card">
          <h3>生成记录</h3>
          <table>
            <tr><th>标题</th><th>时点</th><th></th></tr>
            <tr v-for="item in reports" :key="item.id">
              <td>{{ item.title }} <span v-if="item.stale" class="tag warn">依据已更新</span></td>
              <td>{{ item.businessDate }}</td>
              <td><button class="ghost" @click="current = item">打开</button></td>
            </tr>
          </table>
          <p v-if="!reports.length" class="empty-hint">暂无生成记录，填写主题开始生成汇报。</p>
        </article>
        <article class="card">
          <h3>已发布结论</h3>
          <p v-if="!conclusions.length" class="empty-hint">暂无已发布结论。发布后将保留当时的内容与口径。</p>
          <div v-for="item in conclusions" :key="item.id" class="small" style="padding:8px 0;border-bottom:1px solid var(--line)">
            <strong>{{ item.title }}</strong>
            <div class="muted">{{ item.businessDate }} · {{ item.note }}</div>
            <button class="ghost" @click="current = { body: item.body, stale: false, published: true, id: null }">查看冻结页</button>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { api, flash } from '../api';
import UiDate from '../components/UiDate.vue';

const topic = ref('');
const businessDate = ref(new Date().toISOString().slice(0, 10));
const generating = ref(false);
const reports = ref([]);
const conclusions = ref([]);
const current = ref(null);

async function load() {
  reports.value = await api('/api/reports');
  conclusions.value = await api('/api/conclusions');
}

async function generate() {
  if (generating.value || !topic.value.trim()) return;
  generating.value = true;
  try {
    current.value = await api('/api/reports', { method: 'POST', body: { topic: topic.value, businessDate: businessDate.value } });
    load();
  } catch (error) {
    flash(error.message);
  } finally {
    generating.value = false;
  }
}

async function publish(item) {
  try {
    await api(`/api/reports/${item.id}/publish`, { method: 'POST', body: {} });
    item.published = true;
    load();
  } catch (error) {
    flash(error.message);
  }
}

function print() { window.print(); }
onMounted(load);
</script>
