<template>
  <div>
    <div class="page-head">
      <p class="eyebrow">权限管理</p>
      <h1>角色与可见范围</h1>
      <p>业务人员只看公开材料，分析人员可看内部，知识管理员和系统管理员可看受限材料。</p>
    </div>
    <div class="grid two users-grid">
      <article class="perm-wrap">
        <div class="perm-scroll"><table class="perm-table">
          <tr><th>姓名</th><th>用户名</th><th>角色</th><th>部门</th><th>状态</th><th></th></tr>
          <tr v-for="user in users" :key="user.id">
            <td>{{ user.displayName }}</td>
            <td>{{ user.username }}</td>
            <td>{{ roleName[user.role] }}</td>
            <td>{{ user.department }}</td>
            <td><span class="badge" :class="user.status === 'active' ? 'badge-success' : 'badge-muted'">{{ user.status === 'active' ? '启用' : '停用' }}</span></td>
            <td>
              <button v-if="user.id !== session.user.id" class="ghost" @click="toggle(user)">{{ user.status === 'active' ? '停用' : '启用' }}</button>
            </td>
          </tr>
        </table></div>
      </article>
      <form class="card" @submit.prevent="create">
        <h3>新增用户</h3>
        <label>用户名</label><input v-model="form.username" />
        <label>口令</label><input v-model="form.password" type="password" />
        <label>姓名</label><input v-model="form.displayName" />
        <label>部门</label><input v-model="form.department" />
        <label>角色</label>
        <select v-model="form.role">
          <option value="staff">业务人员</option>
          <option value="analyst">分析人员</option>
          <option value="knowledge_admin">知识管理员</option>
          <option value="admin">系统管理员</option>
        </select>
        <button class="primary" style="margin-top:12px">创建</button>
      </form>
    </div>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { api, flash } from '../api';
import { roleName } from '../labels';
import { session } from '../session';

const users = ref([]);
const form = reactive({ username: '', password: '', displayName: '', department: '', role: 'staff' });

async function load() { users.value = await api('/api/users'); }

async function create() {
  try {
    await api('/api/users', { method: 'POST', body: form });
    form.username = '';
    form.password = '';
    form.displayName = '';
    load();
  } catch (error) {
    flash(error.message);
  }
}

async function toggle(user) {
  try {
    await api(`/api/users/${user.id}/status`, { method: 'POST', body: { status: user.status === 'active' ? 'disabled' : 'active' } });
    load();
  } catch (error) {
    flash(error.message);
  }
}

onMounted(load);
</script>
