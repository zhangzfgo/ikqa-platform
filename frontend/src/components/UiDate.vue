<template>
  <input v-if="!supportsPopover" v-model="model" class="native-date" type="date" :aria-label="ariaLabel" />
  <div v-else ref="field" class="ui-date" @click.self="toggle">
    <input
      v-model="model" type="date" :aria-label="ariaLabel" aria-haspopup="dialog"
      :aria-controls="panelId" :aria-expanded="open" @click.prevent="toggle"
      @keydown.alt.down.prevent="toggle" @keydown.enter.prevent="toggle"
    />
    <span class="date-value" :class="{ 'date-placeholder': !model }" aria-hidden="true">{{ model || placeholder }}</span>
    <button ref="trigger" type="button" class="date-toggle" :aria-label="'选择' + ariaLabel" :popovertarget="panelId">
      <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
        <rect x="3.5" y="5" width="17" height="16" rx="3" />
        <path d="M8 3v4m8-4v4M4 10h16M8 14h1m3 0h1m3 0h.1M8 17h1m3 0h1" />
      </svg>
    </button>
    <div
      :id="panelId" ref="panel" class="date-panel" popover role="dialog" :aria-label="ariaLabel"
      @toggle="onToggle" @keydown.esc.prevent="close" @focusout="onFocusOut"
    >
      <template v-if="open">
        <div class="date-head">
          <button type="button" aria-label="上一年" @click="moveMonth(-12)">«</button>
          <button type="button" aria-label="上个月" @click="moveMonth(-1)">‹</button>
          <strong aria-live="polite">{{ cursor.getFullYear() }}年 {{ cursor.getMonth() + 1 }}月</strong>
          <button type="button" aria-label="下个月" @click="moveMonth(1)">›</button>
          <button type="button" aria-label="下一年" @click="moveMonth(12)">»</button>
        </div>
        <div class="date-grid" @keydown="navigate">
          <span v-for="day in '一二三四五六日'" :key="day">{{ day }}</span>
          <button
            v-for="day in days" :key="day.value" type="button" :aria-label="day.value"
            :class="{ adjacent: day.adjacent }" :tabindex="day.value === activeDay ? 0 : -1" :disabled="day.disabled"
            :aria-current="day.value === today ? 'date' : undefined" :aria-pressed="day.value === model"
            @click="choose(day.value)"
          >{{ day.number }}</button>
        </div>
        <div class="date-footer">
          <button type="button" :disabled="!model" @click="choose('')">清空</button>
          <button type="button" @click="choose(format(new Date()))">今天</button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, useId, watch } from 'vue';
import { autoUpdate, computePosition, flip, hide, offset, shift } from '@floating-ui/dom';

const supportsPopover = 'togglePopover' in HTMLElement.prototype;
const model = defineModel(String);
defineProps({
  ariaLabel: { type: String, required: true },
  placeholder: { type: String, default: '请选择日期' }
});
const field = ref(null);
const trigger = ref(null);
const panel = ref(null);
const panelId = useId();
const open = ref(false);
const cursor = ref(new Date());
const today = ref('');
const activeDay = computed(() => format(cursor.value));

// 业务日期按本地日历读写，避免转为 UTC 后跨日。
function format(date) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return year + '-' + month + '-' + String(date.getDate()).padStart(2, '0');
}

const days = computed(() => {
  const date = new Date(cursor.value);
  date.setDate(1);
  date.setDate(1 - (date.getDay() + 6) % 7);
  return Array.from({ length: 42 }, () => {
    const day = {
      value: format(date),
      number: date.getDate(),
      adjacent: date.getMonth() !== cursor.value.getMonth(),
      disabled: !validYear(date)
    };
    date.setDate(date.getDate() + 1);
    return day;
  });
});

function validYear(date) {
  return date.getFullYear() >= 1 && date.getFullYear() <= 9999;
}

function toggle() {
  panel.value.togglePopover();
}

function onToggle(event) {
  open.value = event.newState === 'open';
  if (!open.value) return;
  today.value = format(new Date());
  const selected = new Date((model.value || today.value) + 'T12:00:00');
  cursor.value = validYear(selected) ? selected : new Date();
}

function onFocusOut(event) {
  if (event.relatedTarget && !panel.value.contains(event.relatedTarget)) panel.value.hidePopover();
}

function close() {
  panel.value.hidePopover();
  trigger.value.focus({ preventScroll: true });
}

function choose(value) {
  model.value = value;
  close();
}

function moveMonth(delta) {
  const date = new Date(cursor.value);
  date.setMonth(date.getMonth() + delta + 1, 0);
  date.setDate(Math.min(cursor.value.getDate(), date.getDate()));
  if (validYear(date)) cursor.value = date;
}

function focusDay() {
  panel.value?.querySelector('[tabindex="0"]')?.focus({ preventScroll: true });
}

function navigate(event) {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  if (step) {
    const date = new Date(cursor.value);
    date.setDate(date.getDate() + step);
    if (validYear(date)) cursor.value = date;
  } else if (event.key === 'PageUp' || event.key === 'PageDown') {
    moveMonth(event.key === 'PageUp' ? -1 : 1);
  } else return;
  event.preventDefault();
  nextTick(focusDay);
}

watch(open, (visible, _, onCleanup) => {
  if (!visible) return;
  const popup = panel.value;
  const anchor = field.value;
  const stop = autoUpdate(anchor, popup, async () => {
    const { x, y, middlewareData } = await computePosition(anchor, popup, {
      strategy: 'fixed', placement: 'bottom-start',
      middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8, crossAxis: true }), hide()]
    });
    if (!open.value || !popup.isConnected) return;
    if (middlewareData.hide.referenceHidden) return popup.hidePopover();
    popup.style.left = x + 'px';
    popup.style.top = y + 'px';
    if (!popup.style.visibility) {
      popup.style.visibility = 'visible';
      focusDay();
    }
  });
  onCleanup(() => {
    stop();
    popup.style.visibility = '';
  });
}, { flush: 'post' });
</script>
