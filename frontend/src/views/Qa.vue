<template>
  <div>
    <div class="qa-hero" v-if="!messages.length">
      <p class="eyebrow">智能问答</p>
      <h1>有什么可以帮您？</h1>
      <p class="hero-sub">先由模型阅读你能看到的材料再回答 · 对不上时再按通用知识回答 · 引用会标出段落</p>
      <form class="qa-box" @submit.prevent="ask">
        <svg class="ic search-ic" aria-hidden="true"><use href="#i-search"></use></svg>
        <input v-model="question" type="text" placeholder="输入问题，例如：这份制度里的时限是多少？" autocomplete="off" aria-label="输入问题" />
        <button class="btn-pill" type="submit" :disabled="loading">{{ loading ? '生成中' : '提问' }}<svg class="ic ic-sm" aria-hidden="true"><use href="#i-arrow-up"></use></svg></button>
      </form>
      <div class="qa-chips">
        <button v-for="item in examples" :key="item" class="qa-chip" type="button" @click="question = item">{{ item }}</button>
      </div>
      <div class="qa-hint">业务时点 <input v-model="businessDate" type="date" /> · 追问会带上本会话的上一问</div>
    </div>

    <div class="welcome" v-if="!messages.length">
      <div class="welcome-head">
        <p class="eyebrow">平台能力</p>
        <h2>每一条结论，都能回到原文。</h2>
      </div>
      <div class="welcome-grid">
        <article class="feat">
          <span class="feat-ic"><svg class="ic" aria-hidden="true"><use href="#i-quote"></use></svg></span>
          <h3>原文溯源</h3>
          <p>结论定位到具体材料的段落或口径版本。点击出处可以回到材料库查看原文。</p>
        </article>
        <article class="feat">
          <span class="feat-ic"><svg class="ic" aria-hidden="true"><use href="#i-shield"></use></svg></span>
          <h3>无据不作答</h3>
          <p>提问后先由模型阅读你能看到的材料再作答，并标出出处。材料对不上时，再由模型按通用知识回答，并标明这不是材料原文。看不到的材料不会发给模型。</p>
        </article>
        <article class="feat">
          <span class="feat-ic"><svg class="ic" aria-hidden="true"><use href="#i-clock"></use></svg></span>
          <h3>口径随时间适用</h3>
          <p>按业务发生时间匹配口径版本。说法冲突时两处原文并列，不替你选一边。</p>
        </article>
      </div>
      <div class="panel" v-if="conversations.length" style="margin-top:18px">
        <div class="panel-head">最近会话<button class="ghost" type="button" @click="fresh">新会话</button></div>
        <div class="doc-list">
          <button v-for="item in conversations" :key="item.id" class="doc-item" type="button" @click="open(item.id)">
            <div class="t"><span>{{ item.title }}</span></div>
            <div class="m">{{ item.updatedAt }}</div>
          </button>
        </div>
      </div>
    </div>

    <div class="qa-result" v-else>
      <div class="row-actions">
        <button class="ghost" type="button" @click="fresh">新会话</button>
        <label class="small">业务时点 <input v-model="businessDate" type="date" /></label>
      </div>
      <div v-for="(item, index) in messages" :key="index" class="msg" :class="item.role === 'user' ? 'msg-user' : 'msg-ai'">
        <span v-if="item.role !== 'user'" class="avt"><svg class="ic" aria-hidden="true"><use href="#i-spark"></use></svg></span>
        <div class="msg-body">
          <div class="answer-text" :class="{ streaming: item.streaming }">{{ item.content || item.status || '正在思考' }}</div>
          <div v-if="item.meta" class="ans-foot">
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
      <form class="qa-box" style="margin:8px 0 0;max-width:none;box-shadow:var(--elev-ring)" @submit.prevent="ask">
        <input v-model="question" type="text" placeholder="继续追问" aria-label="继续追问" />
        <button class="btn-pill" type="submit" :disabled="loading">{{ loading ? '生成中' : '提问' }}</button>
      </form>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue';
import { api, apiStream, flash } from '../api';
import { outcomeName } from '../labels';

const conversations = ref([]);
const messages = ref([]);
const conversationId = ref(null);
const question = ref('');
const businessDate = ref(new Date().toISOString().slice(0, 10));
const loading = ref(false);
const examples = [
  '你好，你是什么模型'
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
