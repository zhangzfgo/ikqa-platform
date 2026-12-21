<template>
  <header class="topbar">
    <div class="topbar-inner">
      <router-link class="brand side-link" to="/qa" aria-label="回到智能问答">
        <span class="brand-mark"><svg class="ic" aria-hidden="true"><use href="#i-spark"></use></svg></span>
        <span class="brand-text"><b>智库问答</b><small>智能知识问答与辅助支撑平台 V2.0</small></span>
      </router-link>
      <nav class="nav" aria-label="主导航">
        <router-link v-for="item in primary" :key="item.to" :to="item.to" custom v-slot="{ href, navigate, isExactActive, isActive }">
          <a :href="href" :aria-current="(item.exact ? isExactActive : isActive) ? 'page' : 'false'" @click="navigate">
            <svg class="ic" aria-hidden="true"><use :href="item.icon"></use></svg>{{ item.label }}
          </a>
        </router-link>
      </nav>
      <div class="top-actions" v-if="session.user">
        <span class="role-chip"><i aria-hidden="true"></i>{{ session.user.department }} · {{ roleName[session.user.role] }}</span>
        <button class="avatar" type="button" :title="'退出 ' + session.user.displayName" @click="logout">{{ session.user.displayName.slice(0, 1) }}</button>
      </div>
    </div>
  </header>
  <div class="shell">
    <aside class="sidebar" aria-label="侧边导航">
      <div class="side-label">工作台</div>
      <router-link v-for="item in workbench" :key="item.to" :to="item.to" class="side-item side-link" :aria-current="isCurrent(item) ? 'true' : 'false'">
        <svg class="ic" aria-hidden="true"><use :href="item.icon"></use></svg><span>{{ item.label }}</span>
      </router-link>
      <div class="side-label">材料分类</div>
      <router-link class="side-item sub side-link" to="/knowledge" :aria-current="route.path === '/knowledge' && !route.query.category ? 'true' : 'false'">
        <span>全部材料</span><span class="count">{{ materials.length }}</span>
      </router-link>
      <router-link v-for="item in categories" :key="item" class="side-item sub side-link" :to="`/knowledge?category=${encodeURIComponent(item)}`" :aria-current="route.query.category === item ? 'true' : 'false'">
        <span>{{ item }}</span><span class="count">{{ countOf(item) }}</span>
      </router-link>
      <div class="side-label">运营与治理</div>
      <router-link to="/" class="side-item side-link" :aria-current="route.path === '/' ? 'true' : 'false'">
        <svg class="ic" aria-hidden="true"><use href="#i-chart"></use></svg><span>运营统计</span>
      </router-link>
      <router-link v-if="isAdmin" to="/users" class="side-item side-link" :aria-current="route.path === '/users' ? 'true' : 'false'">
        <svg class="ic" aria-hidden="true"><use href="#i-shield"></use></svg><span>权限管理</span>
      </router-link>
      <router-link v-if="canAudit" to="/audit" class="side-item side-link" :aria-current="route.path === '/audit' ? 'true' : 'false'"><span>审计追溯</span></router-link>
      <router-link v-if="canAudit" to="/eval" class="side-item side-link" :aria-current="route.path === '/eval' ? 'true' : 'false'"><span>质量评测</span></router-link>
      <router-link to="/system" class="side-item side-link" :aria-current="route.path === '/system' ? 'true' : 'false'"><span>系统与接口</span></router-link>
      <div class="side-foot">
        提问、入库和口径变更都会写入审计。<br />
        <button class="logout" type="button" @click="logout">退出登录</button>
      </div>
    </aside>
    <main class="main">
      <div v-if="ui.error" class="banner">{{ ui.error }}</div>
      <router-view />
    </main>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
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
const primary = computed(() => [
  ...workbench,
  { to: '/', label: '运营统计', icon: '#i-chart', exact: true },
  ...(isAdmin.value ? [{ to: '/users', label: '权限管理', icon: '#i-shield' }] : [])
]);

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

onMounted(async () => {
  try {
    const meta = await api('/api/meta');
    categories.value = meta.categories || [];
    materials.value = await api('/api/materials');
  } catch {
    categories.value = [];
  }
});
</script>
