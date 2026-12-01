import type { IconName } from '@/components/ui/icons'

export interface PersonaSectionMeta {
  id: string
  label: string
  icon: IconName
  hint: string
}

/** 角色设置页的七个分组：目录与表单共用同一份定义，避免两边各写一套后跳到空位置 */
export const PERSONA_SECTIONS = {
  basic: { id: 'persona-basic', label: '基础设定', icon: 'user', hint: '头像、名字、简介、兴趣' },
  prompt: {
    id: 'persona-prompt',
    label: '提示词',
    icon: 'sparkles',
    hint: '角色怎么演、怎么拼进全局提示词',
  },
  voice: {
    id: 'persona-voice',
    label: '说话与行为',
    icon: 'message',
    hint: '风格、规则、示例对话',
  },
  greeting: { id: 'persona-greeting', label: '开场白', icon: 'reply', hint: '新会话的第一句' },
  card: { id: 'persona-card', label: '角色卡', icon: 'folder', hint: '导入导出、标签与旧版正文' },
  model: {
    id: 'persona-model',
    label: '模型与回复',
    icon: 'memory',
    hint: '服务商、模型、回复风格',
  },
  interaction: {
    id: 'persona-interaction',
    label: '互动与关系',
    icon: 'heart',
    hint: '表情包、主动消息、关系',
  },
} as const satisfies Record<string, PersonaSectionMeta>

export type PersonaSectionKey = keyof typeof PERSONA_SECTIONS

/** 按页面上的先后顺序排列，目录直接吃这个数组 */
export const PERSONA_SECTION_LIST: PersonaSectionMeta[] = Object.values(PERSONA_SECTIONS)
