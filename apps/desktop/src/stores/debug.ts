import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { AiDebugSummary, AiGenerationDebug, AiGroupDecision, AiUsageEntry } from '@nenochat/shared'
import { aiApi } from '@/api/ai'

/**
 * 调试模式的数据面：
 * - summaries：每个会话的用量汇总（缓存命中率、token、上下文水位）
 * - decisions：群聊里每个 AI 成员的决策过程，按触发消息分组渲染
 * - usageByRef：按 generationId / logId 查最近一次调用的真实用量
 */
export const useDebugStore = defineStore('debug', () => {
  const summaries = ref<Record<string, AiDebugSummary>>({})
  const decisions = ref<Record<string, AiGroupDecision[]>>({})
  const usageByRef = ref<Record<string, AiUsageEntry>>({})
  /** generationId → 该轮完整调试信息，按轮聚合，不按分条重复 */
  const generations = ref<Record<string, AiGenerationDebug>>({})
  const summaryLoading = ref<Record<string, boolean>>({})
  const generationLoading = new Set<string>()

  async function loadSummary(conversationId: string): Promise<AiDebugSummary | null> {
    if (summaryLoading.value[conversationId]) {
      return summaries.value[conversationId] ?? null
    }
    summaryLoading.value[conversationId] = true
    try {
      const result = await aiApi.debugSummary(conversationId)
      summaries.value[conversationId] = result.summary
      return result.summary
    } catch {
      return summaries.value[conversationId] ?? null
    } finally {
      delete summaryLoading.value[conversationId]
    }
  }

  async function loadDecisions(conversationId: string): Promise<void> {
    try {
      const result = await aiApi.debugDecisions(conversationId)
      decisions.value[conversationId] = result.decisions
    } catch {
      /* 拉不到就先不显示 */
    }
  }

  /** WS 推来的新决策：增量插入并刷新汇总 */
  function applyDecision(decision: AiGroupDecision): void {
    const list = decisions.value[decision.conversationId]
    if (!list) return
    // 模型层回填会复用同一条记录（同 logId），按 id 去重替换
    const index = list.findIndex((item) => item.id === decision.id)
    if (index >= 0) {
      const next = [...list]
      next[index] = decision
      decisions.value[decision.conversationId] = next
    } else {
      decisions.value[decision.conversationId] = [decision, ...list.slice(0, 499)]
    }
    void loadSummary(decision.conversationId)
  }

  /** 消息流需要显示哪些 generation/log 的用量时批量拉一次 */
  async function loadUsageByRefs(refIds: string[]): Promise<void> {
    const missing = refIds.filter((id) => usageByRef.value[id] === undefined)
    if (missing.length === 0) return
    try {
      const result = await aiApi.usageByRefs(missing.slice(0, 200))
      usageByRef.value = { ...usageByRef.value, ...result.usage }
    } catch {
      /* 拉不到就先不显示 */
    }
  }

  /** 批量拉取每轮调试信息：已终结的缓存直接复用，流式中的会反复刷新到终态 */
  async function loadGenerations(generationIds: string[]): Promise<void> {
    const terminal = new Set(['done', 'error', 'cancelled'])
    const missing = [...new Set(generationIds)].filter((id) => {
      if (generationLoading.has(id)) return false
      const cached = generations.value[id]
      // 还没收尾的轮次每次都重拉，直到拿到终态
      return cached === undefined || !terminal.has(cached.status)
    })
    if (missing.length === 0) return
    for (const id of missing) generationLoading.add(id)
    await Promise.all(
      missing.map(async (id) => {
        try {
          const { debug } = await aiApi.debugGeneration(id)
          if (debug) generations.value[id] = debug
        } catch {
          /* 拉不到就先不显示，下次消息变更会重试 */
        } finally {
          generationLoading.delete(id)
        }
      }),
    )
  }

  /** 本轮生成收尾后作废流式期间的缓存，下次渲染重新拉终态 */
  function refreshGeneration(generationId: string): void {
    delete generations.value[generationId]
  }

  function resetConversation(conversationId: string): void {
    delete summaries.value[conversationId]
    delete decisions.value[conversationId]
  }

  return {
    summaries,
    decisions,
    usageByRef,
    generations,
    loadSummary,
    loadDecisions,
    applyDecision,
    loadUsageByRefs,
    loadGenerations,
    refreshGeneration,
    resetConversation,
  }
})
