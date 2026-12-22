import { createRouter, createWebHistory } from 'vue-router';
import { api, getToken } from './api';
import { session } from './session';
import Login from './views/Login.vue';
import Layout from './views/Layout.vue';
import Dashboard from './views/Dashboard.vue';
import Knowledge from './views/Knowledge.vue';
import Qa from './views/Qa.vue';
import Calibers from './views/Calibers.vue';
import Reports from './views/Reports.vue';
import Audit from './views/Audit.vue';
import Eval from './views/Eval.vue';
import Users from './views/Users.vue';
import System from './views/System.vue';

const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition;
    if (to.path !== from.path && !to.hash) return { top: 0 };
  },
  routes: [
    { path: '/login', component: Login },
    {
      path: '/',
      component: Layout,
      children: [
        { path: '', component: Dashboard },
        { path: 'knowledge', component: Knowledge },
        { path: 'knowledge/:id', component: Knowledge },
        { path: 'qa', component: Qa },
        { path: 'calibers', component: Calibers },
        { path: 'reports', component: Reports },
        { path: 'audit', component: Audit, meta: { roles: ['admin', 'knowledge_admin'] } },
        { path: 'eval', component: Eval, meta: { roles: ['admin', 'knowledge_admin'] } },
        { path: 'users', component: Users, meta: { roles: ['admin'] } },
        { path: 'system', component: System }
      ]
    }
  ]
});

router.beforeEach(async (to) => {
  if (to.path === '/login') return getToken() ? '/' : true;
  if (!getToken()) return '/login';
  if (!session.user) {
    try {
      session.user = await api('/api/me');
    } catch {
      return '/login';
    }
  }
  const roles = to.meta.roles;
  if (roles && !roles.includes(session.user.role)) return '/';
  return true;
});

export default router;
