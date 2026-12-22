<template>
  <div>
    <div class="page-bar">
      <div class="page-head">
        <p class="eyebrow">知识接入与管理</p>
        <h1>{{ detail ? detail.title : '材料库' }}</h1>
        <p>历史版本保留。条目数只计有效和修订中的材料，下线和合并不重复计数。</p>
      </div>
      <div class="row-actions">
        <button v-if="detail" class="ghost" @click="router.push('/knowledge')">返回列表</button>
        <button v-if="canEdit" class="primary" @click="openCreate">接入材料</button>
      </div>
    </div>
    <div v-if="successMessage" class="ingest-success" role="status">{{ successMessage }}</div>
    <div v-if="!detail">
      <div class="toolbar" style="margin-bottom:14px">
        <input v-model="keyword" placeholder="搜索标题" @keyup.enter="load" />
        <select v-model="level"><option value="">全部级别</option><option value="public">公开</option><option value="internal">内部</option><option value="confidential">受限</option></select>
        <select v-model="status"><option value="">全部状态</option><option value="active">有效</option><option value="revising">修订中</option><option value="offline">已下线</option><option value="merged">已合并</option></select>
        <button class="ghost" @click="load">筛选</button>
      </div>
      <div class="panel">
        <div class="panel-head"><span>{{ category || '全部材料' }}</span><span class="ph-meta">{{ rows.length }} 份</span></div>
        <div class="doc-list">
          <div v-for="row in rows" :key="row.id" class="doc-item" @click="router.push(`/knowledge/${row.id}`)">
            <div class="t">
              <span class="ftype" :class="fileClass(row)">{{ fileMark(row) }}</span>
              <span>{{ row.title }}</span>
            </div>
            <div class="m">
              <span>{{ row.category }}</span><span class="dot-sep">·</span>
              <span>{{ levelName[row.level] }}</span><span class="dot-sep">·</span>
              <span>{{ statusName[row.status] }}</span><span class="dot-sep">·</span>
              <span>v{{ row.versionCount }}</span><span class="dot-sep">·</span>
              <span>{{ sourceName[row.sourceType] }}</span><span class="dot-sep">·</span>
              <span>{{ row.updatedAt }}</span>
              <button v-if="canEdit" class="danger" type="button" @click.stop="removeMaterial(row)">删除</button>
            </div>
          </div>
          <div v-if="!rows.length" class="empty-hint">知识库是空的。请接入自己的文件，系统不会预置材料。</div>
        </div>
      </div>
    </div>
    <div v-else>
      <div class="card">
        <div class="row-actions">
          <span class="tag">{{ detail.category }}</span>
          <span class="tag">{{ levelName[detail.level] }}</span>
          <span class="tag" :class="statusClass(detail.status)">{{ statusName[detail.status] }}</span>
          <span class="tag">{{ sourceName[detail.sourceType] }}</span>
        </div>
        <div class="row-actions" style="margin-top:12px" v-if="canEdit && detail.status !== 'merged'">
          <button class="ghost" @click="setStatus('revising')">标记修订中</button>
          <button class="ghost" @click="setStatus('active')">结束修订</button>
          <button class="ghost" @click="setStatus('offline')">下线</button>
          <button class="ghost" @click="showVersion = !showVersion">追加新版本</button>
          <button class="ghost" @click="showMerge = !showMerge">合并</button>
          <button class="ghost" @click="distill">用模型重新蒸馏</button>
        </div>
        <div class="row-actions" style="margin-top:12px" v-if="canEdit">
          <button class="danger" type="button" @click="removeMaterial(detail)">删除这份材料</button>
        </div>
        <form v-if="showVersion" class="grid" style="margin-top:12px" @submit.prevent="saveVersion">
          <textarea v-model="versionText" placeholder="新版本正文。旧版本仍可查阅。"></textarea>
          <input v-model="changeNote" placeholder="更正说明，必填" />
          <button class="primary" type="submit">发布为当前有效版本</button>
        </form>
        <form v-if="showMerge" class="toolbar" style="margin-top:12px" @submit.prevent="merge">
          <input v-model.number="intoId" type="number" placeholder="目标材料编号" />
          <select v-model="mergeMode"><option value="redirect">只归并条目</option><option value="as_version">正文作为目标的新版本</option></select>
          <button class="primary">确认合并</button>
        </form>
      </div>
      <article class="card" v-for="version in detail.versions" :key="version.id" style="margin-top:12px" :id="`v${version.id}`">
        <h3>v{{ version.versionNo }} <span class="tag" v-if="version.isCurrent">当前有效</span> <span class="muted small">{{ version.createdAt }} · {{ version.creatorName }} · 脱敏 {{ version.desenseCount }} 处</span></h3>
        <p class="small">留痕：{{ version.changeNote }}</p>
        <p v-if="version.points?.length" class="small">蒸馏要点 {{ version.points.length }} 条 · {{ version.points[0].provider === 'ai' ? '模型' : '规则' }}</p>
        <div v-for="point in version.points || []" :key="point.id" class="small" style="padding:4px 0">
          <span class="tag brass">{{ point.subject }}</span> {{ point.statement }} <span class="muted">{{ point.location }}</span>
        </div>
        <pre v-for="chunk in version.chunks" :key="chunk.id" :id="`chunk-${chunk.id}`" class="chunk"><strong>{{ chunk.location }}</strong>
{{ chunk.content }}</pre>
      </article>
    </div>
    <!-- 挂载到 body，避免页面位移动画改变固定定位弹窗的包含块。 -->
    <Teleport to="body">
    <div v-if="creating" class="dialog-mask" @click.self="!creatingBusy && (creating = false)">
      <form class="dialog" :aria-busy="creatingBusy" @submit.prevent="create">
        <h3>接入材料</h3>
        <fieldset class="ingest-fields" :disabled="creatingBusy">
        <div class="tabs">
          <button type="button" class="ghost" @click="mode = 'file'">文件</button>
          <button type="button" class="ghost" @click="mode = 'online'">在线录入</button>
          <button type="button" class="ghost" @click="mode = 'web'">网页</button>
          <button type="button" class="ghost" @click="mode = 'batch'">批量 JSON</button>
        </div>
        <div class="grid two">
          <div><label>标题</label><input v-model="form.title" /></div>
          <div><label>分类</label><select v-model="form.category"><option v-for="item in categories" :key="item">{{ item }}</option></select></div>
          <div><label>级别</label><select v-model="form.level"><option value="public">公开</option><option value="internal">内部</option><option value="confidential">受限</option></select></div>
        </div>
        <template v-if="mode === 'file'">
          <label>Word / PDF / Excel / TXT / HTML</label>
          <input type="file" @change="form.file = $event.target.files[0]" />
          <p class="small muted">文件只在内存中解析。入库的是脱敏文本，不保留原件。PDF 按页还原正文和表格列，并分段蒸馏全文。扫描件没有文字层时请先识别再上传；已经入库的 PDF 需要重新上传，才能补回当初没抽出的内容。</p>
        </template>
        <template v-else-if="mode === 'online'">
          <label>正文</label>
          <textarea v-model="form.content"></textarea>
        </template>
        <template v-else-if="mode === 'web'">
          <label>公网地址</label>
          <input v-model="form.url" placeholder="https://" />
        </template>
        <template v-else>
          <label>JSON 数组，元素含 title、category、level、content</label>
          <textarea v-model="form.batch"></textarea>
        </template>
        <div v-if="similar.length" class="risk">
          <strong>发现相似材料，请确认是否仍要入库。</strong>
          <div v-for="item in similar" :key="item.id">《{{ item.title }}》相似度 {{ item.score }}</div>
        </div>
        <p v-if="createError" class="risk" role="alert">{{ createError }}</p>
        <p v-if="creatingBusy" class="small muted" role="status">正在入库，请稍候…</p>
        <div class="row-actions" style="margin-top:12px">
          <button class="primary" type="submit">{{ creatingBusy ? '入库中…' : similar.length ? '确认仍然入库' : '入库' }}</button>
          <button class="ghost" type="button" @click="creating = false">取消</button>
        </div>
        </fieldset>
      </form>
    </div>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, flash } from '../api';
import { levelName, sourceName, statusName } from '../labels';
import { session } from '../session';

const route = useRoute();
const router = useRouter();
const rows = ref([]);
const detail = ref(null);
const categories = ref([]);
const keyword = ref('');
const category = ref('');
const level = ref('');
const status = ref('');
const creating = ref(false);
const mode = ref('online');
const similar = ref([]);
const creatingBusy = ref(false);
const successMessage = ref('');
const createError = ref('');
const showVersion = ref(false);
const showMerge = ref(false);
const versionText = ref('');
const changeNote = ref('');
const intoId = ref('');
const mergeMode = ref('redirect');
const form = reactive({ title: '', category: '其他', level: 'internal', content: '', url: '', batch: '', file: null });
const canEdit = computed(() => ['admin', 'knowledge_admin'].includes(session.user?.role));

function fileMark(row) {
  const name = String(row.fileName || '').toLowerCase();
  if (name.endsWith('.pdf')) return 'P';
  if (name.endsWith('.xls') || name.endsWith('.xlsx')) return 'X';
  if (name.endsWith('.doc') || name.endsWith('.docx')) return 'W';
  if (row.sourceType === 'webpage') return '网';
  return 'T';
}

function fileClass(row) {
  const name = String(row.fileName || '').toLowerCase();
  if (name.endsWith('.pdf')) return 'ft-pdf';
  if (name.endsWith('.xls') || name.endsWith('.xlsx')) return 'ft-xls';
  if (name.endsWith('.doc') || name.endsWith('.docx')) return 'ft-word';
  if (row.sourceType === 'webpage') return 'ft-web';
  return 'ft-txt';
}

function statusClass(value) {
  if (value === 'active') return 'good';
  if (value === 'revising') return 'warn';
  if (value === 'offline' || value === 'merged') return 'bad';
  return '';
}

async function load() {
  const query = new URLSearchParams({ keyword: keyword.value, category: category.value, level: level.value, status: status.value });
  rows.value = await api(`/api/materials?${query}`);
}

async function loadDetail(id) {
  try {
    detail.value = await api(`/api/materials/${id}`);
  } catch (error) {
    detail.value = null;
    flash(error.message);
    router.replace('/knowledge');
  }
}

function openCreate() {
  if (creatingBusy.value) return;
  similar.value = [];
  createError.value = '';
  successMessage.value = '';
  creating.value = true;
}

async function create() {
  if (creatingBusy.value) return;
  creatingBusy.value = true;
  createError.value = '';
  flash('');
  try {
    let data;
    const force = similar.value.length > 0;
    if (mode.value === 'file') {
      const body = new FormData();
      body.append('file', form.file);
      body.append('title', form.title);
      body.append('category', form.category);
      body.append('level', form.level);
      if (force) body.append('force', 'true');
      data = await api('/api/materials/upload', { method: 'POST', body });
    } else if (mode.value === 'web') {
      data = await api('/api/materials/webpage', { method: 'POST', body: { ...form, force } });
    } else if (mode.value === 'batch') {
      data = await api('/api/materials/batch', { method: 'POST', body: { items: JSON.parse(form.batch), force } });
    } else {
      data = await api('/api/materials', { method: 'POST', body: { ...form, sourceType: 'online', force } });
    }
    if (data.needConfirm) {
      similar.value = data.similar || [];
      return;
    }
    successMessage.value = data.material
      ? `《${data.material.title}》入库成功`
      : `入库成功，共 ${(data.saved || []).length} 份材料`;
    creating.value = false;
    similar.value = [];
    Object.assign(form, { title: '', content: '', url: '', batch: '', file: null });
    if (data.material) await router.push(`/knowledge/${data.material.id}`);
    else await load();
  } catch (error) {
    if (creating.value) createError.value = error.message;
    else flash(error.message);
  } finally {
    creatingBusy.value = false;
  }
}

async function saveVersion() {
  try {
    await api(`/api/materials/${detail.value.id}/versions`, { method: 'POST', body: { content: versionText.value, changeNote: changeNote.value } });
    showVersion.value = false;
    versionText.value = '';
    changeNote.value = '';
    loadDetail(detail.value.id);
  } catch (error) {
    flash(error.message);
  }
}

async function removeMaterial(row) {
  const id = row?.id;
  const title = row?.title;
  if (!id || !window.confirm(`确定删除《${title}》？正文、历史版本和蒸馏要点会一起删除。已经回答过的问题不会改写。`)) return;
  try {
    await api(`/api/materials/${id}`, { method: 'DELETE' });
    if (detail.value?.id === id) {
      detail.value = null;
      await router.push('/knowledge');
    }
    await load();
  } catch (error) {
    flash(error.message);
  }
}

async function setStatus(next) {
  try {
    detail.value = await api(`/api/materials/${detail.value.id}/status`, { method: 'POST', body: { status: next } });
  } catch (error) {
    flash(error.message);
  }
}

async function distill() {
  try {
    const data = await api(`/api/materials/${detail.value.id}/distill`, { method: 'POST', body: {} });
    detail.value = data.material;
    flash('');
  } catch (error) {
    flash(error.message);
  }
}

async function merge() {
  try {
    await api(`/api/materials/${detail.value.id}/merge`, { method: 'POST', body: { intoId: intoId.value, mode: mergeMode.value } });
    loadDetail(detail.value.id);
  } catch (error) {
    flash(error.message);
  }
}

watch(() => [route.params.id, route.query.category], ([id, queryCategory]) => {
  category.value = queryCategory || '';
  if (id) loadDetail(id);
  else {
    detail.value = null;
    load();
  }
}, { immediate: true });

onMounted(async () => {
  const meta = await api('/api/meta');
  categories.value = meta.categories;
  form.category = meta.categories[0];
});
</script>
