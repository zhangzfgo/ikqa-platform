<template>
  <button
    ref="trigger"
    class="ui-select"
    type="button"
    role="combobox"
    :aria-label="ariaLabel"
    :aria-expanded="open"
    :aria-controls="open ? listId : undefined"
    :aria-activedescendant="open ? listId + '-' + active : undefined"
    :disabled="!items.length"
    @click="toggle"
    @keydown="onKeydown"
    @blur="open = false"
  >
    <span>{{ items[selected]?.label ?? '请选择' }}</span>
    <svg class="ic ic-sm" aria-hidden="true"><use href="#i-chev" /></svg>
  </button>
  <Teleport to="body">
    <div v-if="open" :id="listId" ref="menu" class="ui-select-menu" role="listbox" :aria-label="ariaLabel" @mousedown.prevent>
      <div
        v-for="(item, index) in items"
        :id="listId + '-' + index"
        :key="item.value"
        role="option"
        :aria-selected="index === selected"
        :class="{ highlighted: index === active }"
        @pointermove="active = index"
        @click="choose(index)"
      >
        <span>{{ item.label }}</span>
        <svg v-if="index === selected" class="ic ic-sm" aria-hidden="true"><use href="#i-check" /></svg>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, ref, useId, watch } from 'vue';
import { autoUpdate, computePosition, flip, hide, offset, shift, size } from '@floating-ui/dom';

const model = defineModel();
const props = defineProps({
  ariaLabel: { type: String, required: true },
  options: { type: [Array, Object], required: true },
  allLabel: String
});
const listId = useId();
const trigger = ref(null);
const menu = ref(null);
const open = ref(false);
const active = ref(0);

const items = computed(() => {
  const options = Array.isArray(props.options)
    ? props.options.map((option) => (option && typeof option === 'object'
      ? { value: option.value, label: option.label }
      : { value: option, label: option }))
    : Object.entries(props.options).map(([value, label]) => ({ value, label }));
  if (props.allLabel) options.unshift({ value: '', label: props.allLabel });
  return options;
});
const selected = computed(() => items.value.findIndex(item => String(item.value) === String(model.value)));

function toggle() {
  if (!open.value) {
    trigger.value.focus({ preventScroll: true });
    active.value = Math.max(0, selected.value);
  }
  open.value = !open.value;
}

function choose(index) {
  model.value = items.value[index].value;
  open.value = false;
}

function onKeydown(event) {
  const { key } = event;
  if (!open.value) {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      toggle();
    }
    return;
  }
  const last = items.value.length - 1;
  switch (key) {
    case 'ArrowDown': active.value = Math.min(last, active.value + 1); break;
    case 'ArrowUp': active.value = Math.max(0, active.value - 1); break;
    case 'Home': active.value = 0; break;
    case 'End': active.value = last; break;
    case 'Enter':
    case ' ': choose(active.value); break;
    case 'Escape': open.value = false; break;
    default: return;
  }
  event.preventDefault();
  scrollToActive();
}

function scrollToActive() {
  menu.value?.children[active.value]?.scrollIntoView({ block: 'nearest' });
}

watch(menu, (panel, _, onCleanup) => {
  if (!panel) return;
  const button = trigger.value;
  const stop = autoUpdate(button, panel, async () => {
    const { x, y, middlewareData } = await computePosition(button, panel, {
      strategy: 'fixed',
      placement: 'bottom-start',
      middleware: [
        offset(6), flip({ padding: 8 }), shift({ padding: 8 }), hide(),
        size({
          padding: 8,
          apply({ availableHeight, rects }) {
            panel.style.minWidth = rects.reference.width + 'px';
            panel.style.maxHeight = Math.min(300, availableHeight) + 'px';
          }
        })
      ]
    });
    if (panel !== menu.value) return;
    if (middlewareData.hide.referenceHidden) {
      open.value = false;
      return;
    }
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
    if (!panel.style.visibility) {
      panel.style.visibility = 'visible';
      scrollToActive();
    }
  });
  onCleanup(stop);
});
</script>
