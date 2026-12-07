/**
 * 预设进度条的档位表。
 *
 * 数值型上限不再让用户直接面对输入框：默认在几个有语义的档位之间拖动，
 * 想精确填数字再打开高级模式。value 为 null 表示「交给模型判断」，
 * value 为 -1 表示「不设上限」——两者都排在档位表的首尾，保持滑杆单调。
 */
export interface PresetStep {
  /** 档位名，滑杆上显示成主标题 */
  label: string
  /** 该档的具体含义，主标题下面的一行小字 */
  caption?: string
  value: string | number | null
}

/** 自动互动的各项上限 */
export const PROACTIVE_CAP_STEPS: Record<string, PresetStep[]> = {
  maxPerDay: [
    { label: '极静', caption: '不发主动消息', value: 0 },
    { label: '克制', caption: '每天最多 1 条', value: 1 },
    { label: '少量', caption: '每天最多 2 条', value: 2 },
    { label: '日常', caption: '每天最多 4 条', value: 4 },
    { label: '略多', caption: '每天最多 6 条', value: 6 },
    { label: '活跃', caption: '每天最多 8 条', value: 8 },
    { label: '频繁', caption: '每天最多 16 条', value: 16 },
    { label: '话多', caption: '每天最多 32 条', value: 32 },
    { label: '不限', caption: '不设每日上限', value: -1 },
  ],
  minIdleHours: [
    { label: '心急', caption: '闲下 1 小时就找', value: 1 },
    { label: '稍等', caption: '闲下 2 小时再找', value: 2 },
    { label: '平常', caption: '闲下 3 小时再找', value: 3 },
    { label: '适中', caption: '闲下 4 小时再找', value: 4 },
    { label: '默认', caption: '闲下 6 小时再找', value: 6 },
    { label: '耐心', caption: '闲下 8 小时再找', value: 8 },
    { label: '沉稳', caption: '闲下半天再找', value: 12 },
    { label: '慢热', caption: '闲下一天才找', value: 24 },
    { label: '佛系', caption: '闲下两天才找', value: 48 },
  ],
  chanceProbability: [
    { label: '极低', caption: '每次 2% 机会', value: 2 },
    { label: '保守', caption: '每次 5% 机会', value: 5 },
    { label: '谨慎', caption: '每次 10% 机会', value: 10 },
    { label: '偏低', caption: '每次 15% 机会', value: 15 },
    { label: '均衡', caption: '每次 20% 机会', value: 20 },
    { label: '积极', caption: '每次 30% 机会', value: 30 },
    { label: '激进', caption: '每次 50% 机会', value: 50 },
    { label: '急切', caption: '每次 75% 机会', value: 75 },
    { label: '必发', caption: '每次一定开口', value: 100 },
  ],
  chanceCooldownMinutes: [
    { label: '无冷却', caption: '两条之间不设间隔', value: 0 },
    { label: '极紧', caption: '至少隔 5 分钟', value: 5 },
    { label: '紧凑', caption: '至少隔 15 分钟', value: 15 },
    { label: '频繁', caption: '至少隔 30 分钟', value: 30 },
    { label: '适中', caption: '至少隔 1 小时', value: 60 },
    { label: '从容', caption: '至少隔 2 小时', value: 120 },
    { label: '宽松', caption: '至少隔 6 小时', value: 360 },
    { label: '冷淡', caption: '至少隔 12 小时', value: 720 },
  ],
  momentsPostsPerDay: [
    { label: '静默', caption: '不发动态', value: 0 },
    { label: '偶尔', caption: '每天 1 条', value: 1 },
    { label: '日常', caption: '每天 2 条', value: 2 },
    { label: '略多', caption: '每天 3 条', value: 3 },
    { label: '活跃', caption: '每天 4 条', value: 4 },
    { label: '频繁', caption: '每天 6 条', value: 6 },
    { label: '话多', caption: '每天 8 条', value: 8 },
    { label: '不限', caption: '不设每日上限', value: -1 },
  ],
  momentsCommentsPerDay: [
    { label: '静默', caption: '不评论', value: 0 },
    { label: '极少', caption: '每天 2 条', value: 2 },
    { label: '偶尔', caption: '每天 3 条', value: 3 },
    { label: '少量', caption: '每天 5 条', value: 5 },
    { label: '日常', caption: '每天 8 条', value: 8 },
    { label: '活跃', caption: '每天 12 条', value: 12 },
    { label: '频繁', caption: '每天 16 条', value: 16 },
    { label: '话多', caption: '每天 20 条', value: 20 },
    { label: '不限', caption: '不设每日上限', value: -1 },
  ],
  momentsLikesPerDay: [
    { label: '静默', caption: '不点赞', value: 0 },
    { label: '偶尔', caption: '每天 3 个', value: 3 },
    { label: '少量', caption: '每天 5 个', value: 5 },
    { label: '日常', caption: '每天 8 个', value: 8 },
    { label: '活跃', caption: '每天 12 个', value: 12 },
    { label: '频繁', caption: '每天 16 个', value: 16 },
    { label: '话多', caption: '每天 20 个', value: 20 },
    { label: '不限', caption: '不设每日上限', value: -1 },
  ],
  groupRepliesPerDay: [
    { label: '静默', caption: '不插话', value: 0 },
    { label: '安静', caption: '每群每天 2 条', value: 2 },
    { label: '偶尔', caption: '每群每天 4 条', value: 4 },
    { label: '少量', caption: '每群每天 8 条', value: 8 },
    { label: '日常', caption: '每群每天 12 条', value: 12 },
    { label: '活跃', caption: '每群每天 18 条', value: 18 },
    { label: '频繁', caption: '每群每天 24 条', value: 24 },
    { label: '话多', caption: '每群每天 36 条', value: 36 },
    { label: '不限', caption: '不设每日上限', value: -1 },
  ],
  groupRepliesPerMessage: [
    { label: '独白', caption: '只有 1 个角色接', value: 1 },
    { label: '对答', caption: '最多 2 个角色排队接', value: 2 },
    { label: '热闹', caption: '最多 3 个角色排队接', value: 3 },
    { label: '群聊感', caption: '最多 4 个角色排队接', value: 4 },
    { label: '全员', caption: '最多 5 个角色排队接', value: 5 },
  ],
  groupAutonomyPerDay: [
    { label: '静默', caption: '不主动开话题', value: 0 },
    { label: '偶尔', caption: '每群每天 1 次', value: 1 },
    { label: '日常', caption: '每群每天 2 次', value: 2 },
    { label: '略多', caption: '每群每天 3 次', value: 3 },
    { label: '活跃', caption: '每群每天 4 次', value: 4 },
    { label: '频繁', caption: '每群每天 6 次', value: 6 },
    { label: '话多', caption: '每群每天 8 次', value: 8 },
    { label: '极多', caption: '每群每天 10 次', value: 10 },
    { label: '不限', caption: '不设每日上限', value: -1 },
  ],
  groupReplyProbability: [
    { label: '智能', caption: '交给模型自己判断', value: null },
    { label: '很低', caption: '每次 5% 机会', value: 5 },
    { label: '低', caption: '每次 10% 机会', value: 10 },
    { label: '中', caption: '每次 25% 机会', value: 25 },
    { label: '偏高', caption: '每次 40% 机会', value: 40 },
    { label: '高', caption: '每次 50% 机会', value: 50 },
    { label: '很高', caption: '每次 75% 机会', value: 75 },
    { label: '必回', caption: '每次 100% 机会', value: 100 },
  ],
  groupReplyCooldownMinutes: [
    { label: '默认', caption: '默认 45 秒冷却', value: null },
    { label: '极紧', caption: '至少隔 1 分钟', value: 1 },
    { label: '紧凑', caption: '至少隔 3 分钟', value: 3 },
    { label: '稍紧', caption: '至少隔 5 分钟', value: 5 },
    { label: '从容', caption: '至少隔 15 分钟', value: 15 },
    { label: '克制', caption: '至少隔 30 分钟', value: 30 },
    { label: '疏远', caption: '至少隔 1 小时', value: 60 },
    { label: '冷淡', caption: '至少隔 2 小时', value: 120 },
  ],
}
