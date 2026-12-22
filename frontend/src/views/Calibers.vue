<template>
  <div>
    <div class="page-bar">
      <div class="page-head">
        <p class="eyebrow">口径与知识管理</p>
        <h1>业务口径</h1>
        <p>新版本向后生效。已发布的历史结论不按新口径重算。</p>
      </div>
      <button v-if="canEdit" class="primary" @click="creating = !creating">新建口径</button>
    </div>
    <div class="cal-grid">
      <article class="cal-card" v-for="item in rows" :key="item.id">
          <div class="cal-top"><h3>{{ item.name }}</h3><span class="badge badge-accent">{{ item.code }}</span><span class="badge badge-muted">{{ levelName[item.level] }}</span><span class="badge badge-muted">{{ statusName[item.status] || item.status }}</span></div>
          <div class="cal-hist">
          <div v-for="version in item.versions" :key="version.id" class="h" :class="{ now: version === item.versions[0] }">
            <span class="dot"></span>
            <div class="txt"><b>v{{ version.versionNo }}</b> {{ version.effectiveFrom }} 至 {{ version.effectiveTo || '长期' }}。{{ version.definition }}<div class="muted">适用范围：{{ version.scope }}。{{ version.changeNote }}</div></div>
          </div>
          </div>
          <details v-if="canEdit && item.status === 'active'" class="cal-editor"><summary>维护口径版本</summary>
          <form class="grid" style="margin-top:14px" @submit.prevent="addVersion(item)">
            <input v-model="drafts[item.id].definition" placeholder="新定义" />
            <input v-model="drafts[item.id].scope" placeholder="适用范围" />
            <UiDate v-model="drafts[item.id].effectiveFrom" aria-label="版本生效日期" placeholder="生效日期" />
            <input v-model="drafts[item.id].changeNote" placeholder="变更说明" />
            <div class="row-actions">
              <button class="primary">追加版本</button>
              <button class="ghost" type="button" @click="retire(item)">停用</button>
            </div>
          </form></details>
        </article>
      <form v-if="creating" class="cal-card" @submit.prevent="create">
        <h3>新建口径</h3>
        <label>编码</label><input v-model="form.code" placeholder="CAL-XXX" />
        <label>名称</label><input v-model="form.name" />
        <label>分类</label><UiSelect v-model="form.category" :options="categories" aria-label="分类" />
        <label>级别</label><UiSelect v-model="form.level" :options="levelName" aria-label="级别" />
        <label>定义</label><textarea v-model="form.definition"></textarea>
        <label>适用范围</label><input v-model="form.scope" />
        <label>生效日期</label><UiDate v-model="form.effectiveFrom" aria-label="生效日期" />
        <label>说明</label><input v-model="form.changeNote" />
        <button class="primary" style="margin-top:12px">建立</button>
      </form>
      <article v-else class="cal-card">
        <h3>怎么适用</h3>
        <p class="small">提问或汇报里的业务时点落在哪个生效区间，就引用哪一版。区间接不上时会提示没有生效口径，不会拿邻近版本凑数。</p>
        <p class="small">材料原文如果和台账不一致，问答会两处都写出来。</p>
      </article>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { api, flash } from '../api';
import { levelName, statusName } from '../labels';
import { session } from '../session';
import UiDate from '../components/UiDate.vue';
import UiSelect from '../components/UiSelect.vue';

const rows = ref([]);
const categories = ref([]);
const creating = ref(false);
const drafts = reactive({});
const form = reactive({ code: '', name: '', category: '业务口径', level: 'internal', definition: '', scope: '', effectiveFrom: '', changeNote: '' });
const canEdit = computed(() => ['admin', 'knowledge_admin'].includes(session.user?.role));

async function load() {
  rows.value = await api('/api/calibers');
  for (const item of rows.value) {
    if (!drafts[item.id]) drafts[item.id] = { definition: '', scope: item.versions[0]?.scope || '', effectiveFrom: '', changeNote: '' };
  }
}

async function create() {
  try {
    await api('/api/calibers', { method: 'POST', body: form });
    creating.value = false;
    load();
  } catch (error) {
    flash(error.message);
  }
}

async function addVersion(item) {
  try {
    await api(`/api/calibers/${item.id}/versions`, { method: 'POST', body: drafts[item.id] });
    drafts[item.id] = { definition: '', scope: '', effectiveFrom: '', changeNote: '' };
    load();
  } catch (error) {
    flash(error.message);
  }
}

async function retire(item) {
  try {
    await api(`/api/calibers/${item.id}/retire`, { method: 'POST', body: {} });
    load();
  } catch (error) {
    flash(error.message);
  }
}

onMounted(async () => {
  categories.value = (await api('/api/meta')).categories;
  load();
});
</script>
