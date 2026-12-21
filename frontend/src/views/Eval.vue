<template>
  <div>
    <div class="page-bar">
      <div class="page-head">
        <p class="eyebrow">运营与治理</p>
        <h1>质量评测</h1>
        <p>内置评测集使用独立的模拟语料，只在自查脚本里装载。页面知识库默认是空的，运行结果取决于你已经上传的材料。</p>
      </div>
      <button class="primary" @click="run" :disabled="loading">{{ loading ? '正在评测…' : '运行评测集' }}</button>
    </div>
    <div v-if="report">
      <div class="grid cards">
        <article class="card"><div class="sub">通过</div><div class="metric">{{ report.passed }}/{{ report.total }}</div></article>
        <article class="card"><div class="sub">准确率</div><div class="metric">{{ pct(report.accuracy) }}</div></article>
      </div>
      <p class="small">{{ report.method }}</p>
      <div class="card">
        <table>
          <tr><th>编号</th><th>场景</th><th>角色</th><th>结果</th><th></th></tr>
          <tr v-for="item in report.results" :key="item.id">
            <td>{{ item.id }}</td>
            <td>{{ item.title }}<div class="muted small">{{ item.question }}</div></td>
            <td>{{ roleName[item.role] }}</td>
            <td><span class="tag" :class="item.passed ? 'good' : 'bad'">{{ item.passed ? '通过' : '未通过' }}</span> {{ outcomeName[item.outcome] }}</td>
            <td><button class="ghost" @click="item.open = !item.open">答案</button></td>
          </tr>
        </table>
        <pre v-for="item in report.results.filter((row) => row.open)" :key="item.id + '-a'" class="chunk">{{ item.title }}
{{ item.answer }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { api, flash } from '../api';
import { outcomeName, pct, roleName } from '../labels';

const report = ref(null);
const loading = ref(false);

async function run() {
  loading.value = true;
  try {
    report.value = await api('/api/eval/run', { method: 'POST', body: {} });
    for (const item of report.value.results) item.open = false;
  } catch (error) {
    flash(error.message);
  } finally {
    loading.value = false;
  }
}
</script>
