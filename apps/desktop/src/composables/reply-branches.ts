import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

/** Only the request for the currently visible reply may update the switcher. */
export function useReplyBranches(
  conversationId: Readonly<Ref<string>>,
  replyId: Readonly<Ref<string | null>>,
  fetchBranches: (id: string) => Promise<{ branches: { id: string }[]; activeId: string }>,
) {
  const branchInfo = ref<{ ids: string[]; index: number } | null>(null)
  let epoch = 0
  watch([conversationId, replyId], async ([, id]) => {
    const request = ++epoch
    branchInfo.value = null
    if (!id) return
    try {
      const { branches, activeId } = await fetchBranches(id)
      if (request !== epoch || branches.length < 2) return
      const index = branches.findIndex((branch) => branch.id === activeId)
      branchInfo.value = { ids: branches.map((branch) => branch.id), index: Math.max(0, index) }
    } catch {
      // Branch metadata is optional; the current reply remains readable.
    }
  }, { immediate: true, flush: 'sync' })
  onBeforeUnmount(() => { epoch++ })
  return branchInfo
}
