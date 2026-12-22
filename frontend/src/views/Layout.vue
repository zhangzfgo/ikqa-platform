<template>
  <div class="app">
    <a class="skip-link" href="#main-content">跳转到主要内容</a>
    <aside class="sidebar" aria-label="主导航">
      <router-link class="brand side-link" to="/qa" aria-label="回到智能问答">
        <span class="brand-mark"><svg class="ic" aria-hidden="true"><use href="#i-spark" /></svg></span>
        <span class="brand-text"><b>鸿程智库问答</b><small>智能知识问答与辅助支撑平台 V2.0</small></span>
      </router-link>
      <nav class="side-nav">
        <div class="side-label">工作台</div>
        <router-link v-for="item in workbench" :key="item.to" :to="item.to" class="side-item side-link" :aria-current="isCurrent(item) ? 'true' : 'false'">
          <svg class="ic" aria-hidden="true"><use :href="item.icon" /></svg><span>{{ item.label }}</span>
        </router-link>
        <div class="side-label">材料分类</div>
        <router-link v-for="item in categories" :key="item" class="side-item sub side-link" :to="{ path: '/knowledge', query: { category: item } }" :aria-current="route.path.startsWith('/knowledge') && route.query.category === item ? 'true' : 'false'">
          <span>{{ item }}</span><span class="count">{{ countOf(item) }}</span>
        </router-link>
        <div class="side-label">运营与治理</div>
        <router-link v-for="item in governance" :key="item.to" :to="item.to" class="side-item side-link" :aria-current="route.path === item.to ? 'true' : 'false'">
          <svg class="ic" aria-hidden="true"><use :href="item.icon" /></svg><span>{{ item.label }}</span>
        </router-link>
      </nav>
      <div v-if="session.user" class="side-user">
        <span class="avatar" aria-hidden="true">{{ session.user.displayName.slice(0, 1) }}</span>
        <div class="u-main"><b>{{ session.user.displayName }} · {{ session.user.department }}</b><span>{{ roleName[session.user.role] }}</span></div>
        <button class="icon-button" type="button" title="退出登录" aria-label="退出登录" @click="logout"><svg class="ic" aria-hidden="true"><use href="#i-logout" /></svg></button>
      </div>
    </aside>
    <div class="content">
      <header class="topbar">
        <nav class="crumb" aria-label="当前位置"><span>{{ currentGroup }}</span><svg class="ic" aria-hidden="true"><use href="#i-chev" /></svg><b>{{ currentPage }}</b></nav>
        <div class="top-actions" v-if="session.user">
          <span class="env-pill"><i aria-hidden="true" />全部问答留审计日志</span>
          <span class="avatar sm" :title="session.user.displayName + ' · ' + roleName[session.user.role]">{{ session.user.displayName.slice(0, 1) }}</span>
          <button class="logout mobile-logout" type="button" @click="logout">退出</button>
        </div>
      </header>
      <main id="main-content" class="main" tabindex="-1">
        <div v-if="ui.error" class="banner" role="alert">{{ ui.error }}</div>
        <router-view v-slot="{ Component }"><component :is="Component" class="view active" /></router-view>
      </main>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, provide, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, setToken, ui } from '../api';
import { roleName } from '../labels';
import { session } from '../session';

const route = useRoute();
const router = useRouter();
const materials = ref([]);
const categories = ref([]);
const canAudit = computed(() => ['admin', 'knowledge_admin'].includes(session.user?.role));
const isAdmin = computed(() => session.user?.role === 'admin');
const workbench = [
  { to: '/qa', label: '智能问答', icon: '#i-chat' },
  { to: '/knowledge', label: '材料库', icon: '#i-folder' },
  { to: '/calibers', label: '口径管理', icon: '#i-book' },
  { to: '/reports', label: '分析汇报', icon: '#i-report' }
];
const governance = computed(() => [
  { to: '/', label: '运营统计', icon: '#i-chart' },
  ...(isAdmin.value ? [{ to: '/users', label: '权限管理', icon: '#i-shield' }] : []),
  ...(canAudit.value ? [
    { to: '/audit', label: '审计追溯', icon: '#i-quote' },
    { to: '/eval', label: '质量评测', icon: '#i-check' }
  ] : []),
  { to: '/system', label: '系统与接口', icon: '#i-settings' }
]);
const currentPage = computed(() => [...workbench, ...governance.value].find(isCurrent)?.label || '工作台');
const currentGroup = computed(() => workbench.some(isCurrent) ? '工作台' : '运营与治理');

function isCurrent(item) {
  if (item.to === '/knowledge') return route.path.startsWith('/knowledge');
  return route.path === item.to;
}

function countOf(name) {
  return materials.value.filter((row) => row.category === name).length;
}

function logout() {
  setToken('');
  session.user = null;
  router.push('/login');
}

async function refreshMaterials() {
  try { materials.value = await api('/api/materials'); } catch { materials.value = []; }
}
provide('navigationMaterials', materials);
provide('refreshMaterials', refreshMaterials);
onMounted(async () => {
  try { categories.value = (await api('/api/meta')).categories || []; } catch { categories.value = []; }
  await refreshMaterials();
});
watch(() => route.path, refreshMaterials);
</script>
