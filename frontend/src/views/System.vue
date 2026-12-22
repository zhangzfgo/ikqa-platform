<template>
  <div>
    <div class="page-head">
      <p class="eyebrow">运营与治理</p>
      <h1>系统与接口</h1>
      <p>备份可恢复整库。开放接口在演示环境只模拟外部渠道。</p>
    </div>
    <div class="grid two">
      <article class="card">
        <h3>方案取舍</h3>
        <p class="small" v-for="item in meta.decisions || []" :key="item">{{ item }}</p>
        <h3>预留接口</h3>
        <div v-for="item in meta.interfaces || []" :key="item.path" class="small" style="padding:8px 0;border-top:1px solid var(--line)">
          <span class="tag brass">{{ item.method }}</span> {{ item.path }}
          <div class="muted">{{ item.note }} 认证：{{ item.auth }}</div>
        </div>
        <p v-if="meta.demoApiKey" class="small">演示密钥：{{ meta.demoApiKey }}</p>
      </article>
      <article class="card">
        <h3>问答模型</h3>
        <p class="small">上传的公司文件会先脱敏，再蒸馏成带出处的知识点。问答只把这些要点交给模型；数字或代号对不上原文时，自动退回摘录。</p>
        <p v-if="ai"><span class="tag" :class="ai.enabled ? 'good' : 'warn'">{{ ai.enabled ? '已启用' : '未启用' }}</span> {{ ai.model || '未配置' }} <span class="muted">{{ ai.keyHint }}</span></p>
        <form v-if="isAdmin" class="grid" @submit.prevent="saveAi">
          <input v-model="aiForm.baseUrl" placeholder="接口地址，如 https://api.deepseek.com/v1" />
          <input v-model="aiForm.model" placeholder="模型名，如 deepseek-chat" />
          <input v-model="aiForm.apiKey" type="password" placeholder="密钥，留空则保持原密钥" />
          <label class="small"><input type="checkbox" v-model="aiForm.enabled" style="width:auto" /> 启用模型问答和蒸馏</label>
          <div class="row-actions">
            <button class="primary">保存</button>
            <button class="ghost" type="button" @click="testAi">测试连接</button>
            <button class="ghost" type="button" @click="distillAll">蒸馏现有材料</button>
          </div>
        </form>
        <p v-if="aiMessage" class="small">{{ aiMessage }}</p>
      </article>
      <article class="card" v-if="isAdmin">
        <h3>备份与恢复</h3>
        <button class="primary" @click="backup">生成备份</button>
        <table>
          <tr v-for="name in backups" :key="name"><td>{{ name }}</td><td><button class="danger" @click="restore(name)">恢复</button></td></tr>
        </table>
        <h3>调整统计口径</h3>
        <form class="grid" @submit.prevent="saveStat">
          <input v-model="stat.code" placeholder="编码，如 HIT" />
          <input v-model="stat.name" placeholder="名称" />
          <textarea v-model="stat.definition" placeholder="定义"></textarea>
          <UiDate v-model="stat.effectiveFrom" aria-label="统计口径生效日期" placeholder="生效日期" />
          <input v-model="stat.changeNote" placeholder="变更说明" />
          <button class="primary">追加口径版本</button>
        </form>
      </article>
      <article class="card">
        <h3>口径变更记录</h3>
        <div v-for="item in definitions" :key="item.id" class="small" style="padding:8px 0;border-top:1px solid var(--line)">
          <strong>{{ item.code }} v{{ item.versionNo }}</strong> {{ item.name }} · {{ item.effectiveFrom }}
          <div>{{ item.definition }}</div>
          <div class="muted">{{ item.changeNote }}</div>
        </div>
      </article>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { api, flash } from '../api';
import { session } from '../session';
import UiDate from '../components/UiDate.vue';

const meta = ref({});
const backups = ref([]);
const definitions = ref([]);
const ai = ref(null);
const aiMessage = ref('');
const aiForm = reactive({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '', enabled: false });
const stat = reactive({ code: 'HIT', name: '命中', definition: '', effectiveFrom: '', changeNote: '', params: { hitScore: 0.6, lowScore: 0.34 } });
const isAdmin = computed(() => session.user?.role === 'admin');

async function load() {
  meta.value = await api('/api/meta');
  definitions.value = await api('/api/stats/definitions');
  ai.value = await api('/api/ai/status');
  aiForm.baseUrl = ai.value.baseUrl || aiForm.baseUrl;
  aiForm.model = ai.value.model || aiForm.model;
  aiForm.enabled = Boolean(ai.value.enabled);
  if (isAdmin.value) backups.value = await api('/api/system/backups');
}

async function saveAi() {
  try {
    ai.value = await api('/api/ai/settings', { method: 'POST', body: aiForm });
    aiForm.apiKey = '';
    aiMessage.value = '模型配置已保存';
  } catch (error) {
    flash(error.message);
  }
}

async function testAi() {
  try {
    const data = await api('/api/ai/test', { method: 'POST', body: {} });
    aiMessage.value = `连接成功：${data.reply}`;
  } catch (error) {
    flash(error.message);
  }
}

async function distillAll() {
  try {
    const data = await api('/api/ai/distill', { method: 'POST', body: {} });
    aiMessage.value = `已处理 ${data.total} 份材料，模型蒸馏 ${data.ai} 份，规则蒸馏 ${data.rules} 份`;
  } catch (error) {
    flash(error.message);
  }
}

async function backup() {
  try {
    await api('/api/system/backup', { method: 'POST', body: {} });
    load();
  } catch (error) {
    flash(error.message);
  }
}

async function restore(name) {
  if (!window.confirm(`恢复 ${name} 会替换当前库，确定继续？`)) return;
  try {
    await api('/api/system/restore', { method: 'POST', body: { name } });
    location.reload();
  } catch (error) {
    flash(error.message);
  }
}

async function saveStat() {
  try {
    await api('/api/stats/definitions', { method: 'POST', body: stat });
    stat.definition = '';
    stat.changeNote = '';
    load();
  } catch (error) {
    flash(error.message);
  }
}

onMounted(load);
</script>
