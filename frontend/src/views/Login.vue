<template>
  <div class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <span class="brand-mark"><svg class="ic" aria-hidden="true"><use href="#i-spark"></use></svg></span>
      <p class="eyebrow" style="margin-top:16px">智能知识问答与辅助支撑平台 V2.0</p>
      <h1>登录</h1>
      <p class="hint">口令只在本机校验。点下面的身份可以填入演示账号。</p>
      <div class="field">
        <label>用户名</label>
        <input v-model="username" autocomplete="username" />
      </div>
      <div class="field" style="margin-top:12px">
        <label>口令</label>
        <input v-model="password" type="password" autocomplete="current-password" />
      </div>
      <button class="btn-pill" style="margin-top:18px;width:100%" :disabled="loading">{{ loading ? '正在核对…' : '进入平台' }}</button>
      <p v-if="error" class="hint" style="color:#b91c1c">{{ error }}</p>
      <div class="accounts">
        <button v-for="item in accounts" :key="item.username" type="button" @click="pick(item)">
          {{ item.label }}
          <small>{{ item.username }} / {{ item.password }}</small>
        </button>
      </div>
    </form>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, setToken } from '../api';
import { session } from '../session';

const router = useRouter();
const username = ref('analyst');
const password = ref('Analyst@123');
const loading = ref(false);
const error = ref('');
const accounts = [
  { label: '系统管理员', username: 'admin', password: 'Admin@123' },
  { label: '知识管理员', username: 'editor', password: 'Editor@123' },
  { label: '分析人员', username: 'analyst', password: 'Analyst@123' },
  { label: '业务人员', username: 'staff', password: 'Staff@123' }
];

function pick(item) {
  username.value = item.username;
  password.value = item.password;
}

async function submit() {
  loading.value = true;
  error.value = '';
  try {
    const data = await api('/api/auth/login', { method: 'POST', body: { username: username.value, password: password.value } });
    setToken(data.token);
    session.user = data.user;
    router.push('/qa');
  } catch (err) {
    error.value = err.message;
  } finally {
    loading.value = false;
  }
}
</script>
