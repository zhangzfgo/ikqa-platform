<template>
  <div>
    <div class="qa-hero" v-if="!messages.length">
      <div class="hero-grid"><div class="hero-copy">
      <p class="eyebrow light">智能问答</p>
      <h1>问一句，<br />答案回到原文。</h1>
      <p class="hero-sub">答案附原文出处 · 口径按业务时点适用 · 冲突时并列展示</p>
      <form class="qa-box" @submit.prevent="ask">
        <svg class="ic search-ic" aria-hidden="true"><use href="#i-search"></use></svg>
        <input v-model="question" type="text" placeholder="输入问题，例如：差旅报销标准是多少？" autocomplete="off" aria-label="输入问题" />
        <button class="btn-pill" type="submit" :disabled="loading || !question.trim()">{{ loading ? '生成中' : '提问' }}<svg class="ic ic-sm" aria-hidden="true"><use href="#i-arrow-up"></use></svg></button>
      </form>
      <div class="qa-chips">
        <button v-for="item in examples" :key="item" class="qa-chip" type="button" @click="question = item">{{ item }}</button>
      </div>
      <div class="qa-hint">
        <div class="qa-date">业务时点 <UiDate v-model="businessDate" aria-label="业务时点" /></div>
        <span>可连续追问</span>
      </div>
      </div>
            <div class="hero-art" aria-hidden="true">
              <span class="art-cap"><svg class="ic"><use href="#i-pin"></use></svg>出处展示示意 · 每个结论定位到段落</span>
              <div class="src-card c1">
                <span class="sc-badge ft-word">W</span>
                <span class="sc-body"><span class="sc-title">差旅费报销管理办法 v2.1</span><span class="sc-loc">第三章 第 3.2 节 · 住宿费分档标准表</span></span>
                <span class="sc-ok"><svg class="ic"><use href="#i-check"></use></svg>示意</span>
              </div>
              <div class="src-card c2">
                <span class="sc-badge ft-xls">X</span>
                <span class="sc-body"><span class="sc-title">差旅标准速查表 v1.0</span><span class="sc-loc">Sheet1 · 城市档对照</span></span>
                <span class="sc-ok"><svg class="ic"><use href="#i-check"></use></svg>示意</span>
              </div>
              <div class="src-card c3">
                <span class="sc-badge ft-txt">T</span>
                <span class="sc-body"><span class="sc-title">费用归集口径说明 v3.0</span><span class="sc-loc">第一节 · 新口径科目结构</span></span>
                <span class="sc-ok"><svg class="ic"><use href="#i-check"></use></svg>示意</span>
              </div>
            </div>
      </div>
    </div>

    <div class="welcome" v-if="!messages.length">
      <div class="welcome-head"><div>
        <p class="eyebrow">平台能力</p>
        <h2>每一条结论，都能回到原文。</h2>
      </div></div>
      <div class="welcome-grid">
        <article class="feat">
          <span class="feat-ic"><svg class="ic" aria-hidden="true"><use href="#i-quote"></use></svg></span>
          <h3>原文溯源</h3>
          <p>结论定位到具体材料的段落或口径版本。点击出处可以回到材料库查看原文。</p>
        </article>
        <article class="feat">
          <span class="feat-ic"><svg class="ic" aria-hidden="true"><use href="#i-shield"></use></svg></span>
          <h3>回答有边界</h3>
          <p>只依据您有权查看的材料和口径回答。查不到可引用依据时，系统会提示“未查询到相关知识点”。</p>
        </article>
        <article class="feat">
          <span class="feat-ic"><svg class="ic" aria-hidden="true"><use href="#i-clock"></use></svg></span>
          <h3>口径随时间适用</h3>
          <p>按业务发生时间匹配口径版本。说法冲突时两处原文并列，不替你选一边。</p>
        </article>
      </div>
      <div class="panel" v-if="conversations.length" style="margin-top:18px">
        <div class="panel-head">最近会话<button class="ghost" type="button" :disabled="loading" @click="fresh">新会话</button></div>
        <div class="doc-list">
          <button v-for="item in conversations" :key="item.id" class="doc-item" type="button" @click="open(item.id)">
            <div class="t"><span>{{ item.title }}</span></div>
            <div class="m">{{ item.updatedAt }}</div>
          </button>
        </div>
      </div>
    </div>

    <div class="qa-result" v-else aria-live="polite" :aria-busy="loading">
      <div class="row-actions">
        <button class="ghost" type="button" :disabled="loading" @click="fresh">新会话</button>
        <div class="small qa-date">业务时点 <UiDate v-model="businessDate" aria-label="业务时点" /></div>
      </div>
      <div v-for="(item, index) in messages" :key="index" class="msg" :class="item.role === 'user' ? 'msg-user' : 'msg-ai'">
        <span v-if="item.role !== 'user'" class="avt"><svg class="ic" aria-hidden="true"><use href="#i-spark"></use></svg></span>
        <div class="msg-body">
          <div class="answer-text" :class="{ streaming: item.streaming }">{{ item.content || item.status || '正在思考' }}</div>
          <div v-if="item.meta && item.content !== outcomeName.no_evidence" class="ans-foot">
            <span class="badge" :class="item.meta.publicOutcome === 'hit' ? 'badge-success' : 'badge-warn'">{{ outcomeName[item.meta.publicOutcome] }}</span>
            <span v-if="item.meta.aiUsed" class="badge badge-accent">模型综合</span>
            <span class="badge badge-muted">时点 {{ item.meta.businessDate }}</span>
          </div>
          <div v-if="item.meta?.citations?.length" class="cite-list">
            <router-link v-for="(cite, citeIndex) in item.meta.citations" :key="cite.key || cite.versionId" class="cite side-link" :to="linkOf(cite)">
              <span class="pin">{{ citeIndex + 1 }}</span>
              <span class="cite-main"><span class="cite-title">{{ cite.title }}</span><span class="cite-loc">{{ cite.location }}</span></span>
            </router-link>
          </div>
        </div>
      </div>
      <div v-if="loading" class="typing" role="status" aria-label="正在生成回答"><i></i><i></i><i></i><span class="sr-only">正在生成回答</span></div>
      <form class="qa-box followup-box" @submit.prevent="ask">
        <input v-model="question" type="text" placeholder="继续追问" aria-label="继续追问" />
        <button class="btn-pill" type="submit" :disabled="loading || !question.trim()">{{ loading ? '生成中' : '提问' }}</button>
      </form>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue';
import { api, apiStream, flash } from '../api';
import { outcomeName } from '../labels';
import UiDate from '../components/UiDate.vue';

const conversations = ref([]);
const messages = ref([]);
const conversationId = ref(null);
const question = ref('');
const businessDate = ref(new Date().toISOString().slice(0, 10));
const loading = ref(false);
const examples = [
  '数据共享的审批时限是多久？',
  '差旅报销标准是多少？',
  '知识条目是否包含已下线材料？',
  '2024 年的活跃用户按哪个口径统计？',
  '现在的活跃用户是如何定义的？',
  '材料补正时限是多久？'
];

function linkOf(cite) {
  if (cite.type === 'material') return `/knowledge/${cite.materialId}#chunk-${cite.chunkId || ''}`;
  return '/calibers';
}

async function loadList() {
  conversations.value = await api('/api/conversations');
}

async function open(id) {
  const data = await api(`/api/conversations/${id}`);
  conversationId.value = data.id;
  messages.value = data.messages;
}

function fresh() {
  conversationId.value = null;
  messages.value = [];
}

async function scrollDown() {
  await nextTick();
  window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
}

async function ask() {
  if (!question.value.trim() || loading.value) return;
  loading.value = true;
  const asked = question.value;
  messages.value.push({ role: 'user', content: asked });
  messages.value.push({ role: 'assistant', content: '', status: '正在思考', streaming: true, meta: null });
  const reply = messages.value[messages.value.length - 1];
  question.value = '';
  scrollDown();
  try {
    const data = await apiStream('/api/qa/ask-stream', {
      conversationId: conversationId.value,
      question: asked,
      businessDate: businessDate.value
    }, (event) => {
      if (event.type === 'status') reply.status = event.text;
      if (event.type === 'delta') {
        reply.status = '';
        reply.content += event.text;
      }
      if (event.type === 'replace') {
        reply.status = '';
        reply.content = event.text;
      }
      scrollDown();
    });
    conversationId.value = data.conversationId;
    reply.content = data.answer;
    reply.status = '';
    reply.streaming = false;
    reply.meta = { publicOutcome: data.publicOutcome, businessDate: data.businessDate, citations: data.citations, aiUsed: data.aiUsed };
    loadList();
  } catch (error) {
    messages.value = messages.value.filter((item) => item !== reply);
    if (!messages.value.length || messages.value[messages.value.length - 1].role !== 'user' || messages.value[messages.value.length - 1].content !== asked) {
      question.value = asked;
    } else {
      messages.value.pop();
      question.value = asked;
    }
    flash(error.message);
  } finally {
    loading.value = false;
    scrollDown();
  }
}

onMounted(loadList);
</script>
