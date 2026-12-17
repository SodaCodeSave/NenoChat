<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from '@/components/ui/Icon.vue'
import { useContextMenu } from '@/composables/use-context-menu'
import { popoverOrigin } from '@/composables/popover-origin'

const menu = useContextMenu()
const panel = ref<HTMLElement | null>(null)

/** 菜单不能超出视口 */
const placement = computed(() => {
  const width = 192
  const height = itemKeys.value.length * 34 + 8
  return {
    left: Math.max(8, Math.min(menu.state.x, window.innerWidth - width - 8)),
    top: Math.max(8, Math.min(menu.state.y, window.innerHeight - height - 8)),
    width,
    height,
  }
})
/** 从点击处向右下展开；贴到窗口右边或底边时锚点跟着夹回来 */
const position = computed(() => ({
  left: `${placement.value.left}px`,
  top: `${placement.value.top}px`,
  transformOrigin: popoverOrigin(menu.state.x, menu.state.y, placement.value),
}))

/** 输入框场景才有完整编辑项，静态文字只有复制/剪切/全选 */
const itemKeys = computed(() => {
  switch (menu.state.kind) {
    case 'editable':
      return ['undo', 'cut', 'copy', 'paste', 'selectAll']
    case 'selection':
      return ['copy', 'cut', 'selectAll']
    case 'image':
      return ['copyImage', 'copyImageUrl', 'saveImage']
    case 'link':
      return ['copyLink', 'openLink']
  }
})

const labels: Record<string, string> = {
  undo: '撤销',
  cut: '剪切',
  copy: '复制',
  paste: '粘贴',
  selectAll: '全选',
  copyImage: '复制图片',
  copyImageUrl: '复制图片地址',
  saveImage: '另存为',
  copyLink: '复制链接地址',
  openLink: '打开链接',
}

const icons: Record<string, 'undo' | 'cut' | 'copy' | 'paste' | 'selectAll' | 'download' | 'openExternal' | 'image'> = {
  undo: 'undo',
  cut: 'cut',
  copy: 'copy',
  paste: 'paste',
  selectAll: 'selectAll',
  copyImage: 'image',
  copyImageUrl: 'copy',
  saveImage: 'download',
  copyLink: 'copy',
  openLink: 'openExternal',
}

async function runAction(key: string): Promise<void> {
  const editable = menu.state.editable
  switch (key) {
    case 'undo':
      if (editable) await menu.undo(editable)
      break
    case 'cut':
      if (editable) await menu.cut(editable)
      else await menu.copy(menu.state.text)
      break
    case 'copy':
      await menu.copy(menu.state.text)
      break
    case 'paste':
      if (editable) await menu.paste(editable)
      break
    case 'selectAll':
      if (editable) menu.selectAll(editable)
      else menu.selectTextAll()
      break
    case 'copyImage':
      await menu.copyImage(menu.state.text)
      break
    case 'copyImageUrl':
      await menu.copy(menu.state.text)
      break
    case 'saveImage':
      await menu.saveImage(menu.state.text, menu.state.fileName)
      break
    case 'copyLink':
      await menu.copy(menu.state.text)
      break
    case 'openLink':
      await menu.openLink(menu.state.text)
      break
  }
  menu.close()
}

/** 点到菜单外或滚动时收起 */
function onPointerDown(event: PointerEvent): void {
  if (panel.value && !panel.value.contains(event.target as Node)) menu.close()
}
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') menu.close()
}
function onScroll(): void {
  menu.close()
}

onMounted(() => {
  document.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('scroll', onScroll, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointerDown)
  document.removeEventListener('keydown', onKeydown)
  window.removeEventListener('scroll', onScroll, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="menu.state.visible"
      ref="panel"
      class="pop-in fixed z-[60] min-w-[160px] overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-[var(--shadow-soft)]"
      :style="position"
      @click.stop
      @contextmenu.prevent
    >
      <button
        v-for="key in itemKeys"
        :key="key"
        type="button"
        class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-text hover:bg-surface-2"
        @click="runAction(key)"
      >
        <Icon :name="icons[key]" :size="14" />
        {{ labels[key] }}
      </button>
    </div>
  </Teleport>
</template>
