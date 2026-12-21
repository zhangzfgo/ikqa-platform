<template>
  <div>
    <div class="page-bar">
      <div class="page-head">
        <p class="eyebrow">运营与治理</p>
        <h1>审计追溯</h1>
        <p>问答、入库和口径变更都追加记录。记录带哈希链，不能改、不能删。</p>
      </div>
      <div class="toolbar">
        <input v-model="action" placeholder="按动作筛选，如 问答" @keyup.enter="load" />
        <button class="ghost" @click="load">查询</button>
        <button class="primary" @click="verify">校验哈希链</button>
      </div>
    </div>
    <div>
      <p v-if="result" class="card">审计链 {{ result.audit.ok ? '完整' : '断裂' }}（{{ result.audit.rows }} 条） · 问答链 {{ result.qa.ok ? '完整' : '断裂' }}（{{ result.qa.rows }} 条）</p>
      <div class="card">
        <table>
          <tr><th>时间</th><th>人员</th><th>动作</th><th>对象</th><th>说明</th></tr>
          <tr v-for="row in rows" :key="row.id">
            <td>{{ row.created_at }}</td>
            <td>{{ row.actor_name }}</td>
            <td>{{ row.action }}</td>
            <td>{{ row.target_type }} {{ row.target_id }}</td>
            <td>{{ row.detail }}</td>
          </tr>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { api, flash } from '../api';

const rows = ref([]);
const action = ref('');
const result = ref(null);

async function load() {
  const query = action.value ? `?action=${encodeURIComponent(action.value)}` : '';
  rows.value = await api(`/api/audit${query}`);
}

async function verify() {
  try {
    result.value = await api('/api/audit/verify');
  } catch (error) {
    flash(error.message);
  }
}

onMounted(load);
</script>
