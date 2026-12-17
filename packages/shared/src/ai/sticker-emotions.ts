/**
 * 表情包情绪词表：AI 识图与提示词协议共用同一套通用英文情绪单词。
 * 表情按情绪归类，AI 只输出情绪词，落库时再随机挑一张同情绪的表情。
 */
export interface StickerEmotionDef {
  word: string
  label: string
  aliases: string[]
}

export const STICKER_EMOTIONS: readonly StickerEmotionDef[] = [
  {
    word: 'happy',
    label: '开心',
    aliases: ['高兴', '快乐', '喜悦', '笑', '微笑', 'joy', 'joyful', 'glad', 'cheerful', 'smile', 'smiling', 'laugh', 'laughing', 'pleased', 'delight', 'delighted'],
  },
  {
    word: 'excited',
    label: '兴奋',
    aliases: ['激动', '期待', 'excitedly', 'thrilled', 'hype'],
  },
  {
    word: 'love',
    label: '喜欢',
    aliases: ['爱', '喜欢', '爱心', '比心', '心动', '恋爱', 'heart', 'hearts', 'loving', 'affection', 'crush', 'adore'],
  },
  {
    word: 'shy',
    label: '害羞',
    aliases: ['羞涩', '脸红', '腼腆', 'bashful', 'blush', 'blushing'],
  },
  {
    word: 'embarrassed',
    label: '尴尬',
    aliases: ['窘迫', 'awkward', 'embarrassing'],
  },
  {
    word: 'sad',
    label: '难过',
    aliases: ['伤心', '悲伤', '失落', '沮丧', 'unhappy', 'sorrow', 'sorrowful', 'depressed', 'down', 'upset', 'gloomy'],
  },
  {
    word: 'crying',
    label: '哭泣',
    aliases: ['哭', '大哭', '流泪', '泪目', '委屈', 'cry', 'tears', 'tearful', 'sobbing', 'sob'],
  },
  {
    word: 'angry',
    label: '生气',
    aliases: ['愤怒', '恼怒', '火大', '暴躁', 'mad', 'rage', 'furious', 'angrily'],
  },
  {
    word: 'annoyed',
    label: '烦躁',
    aliases: ['烦', '烦躁', '不爽', '不耐烦', 'irritated', 'frustrated', 'impatient'],
  },
  {
    word: 'surprised',
    label: '惊讶',
    aliases: ['吃惊', '震惊', '意外', 'shock', 'shocked', 'amazed', 'astonished', 'surprise'],
  },
  {
    word: 'scared',
    label: '害怕',
    aliases: ['恐惧', '惊恐', '吓', 'afraid', 'fear', 'frightened', 'terrified', 'scary'],
  },
  {
    word: 'confused',
    label: '困惑',
    aliases: ['疑惑', '迷茫', '不解', '问号', 'confusion', 'puzzled', 'puzzling', 'unsure'],
  },
  {
    word: 'speechless',
    label: '无语',
    aliases: ['沉默', '无言', '汗', 'dumbfounded'],
  },
  {
    word: 'tired',
    label: '疲惫',
    aliases: ['累', '疲惫', '疲倦', 'exhausted', 'fatigue', 'weary'],
  },
  {
    word: 'sleepy',
    label: '困倦',
    aliases: ['困', '睡觉', '晚安', '打瞌睡', 'sleep', 'sleeping', 'drowsy', 'yawn'],
  },
  {
    word: 'bored',
    label: '无聊',
    aliases: ['呆', '发呆', 'boring', 'idle', 'dull'],
  },
  {
    word: 'thinking',
    label: '思考',
    aliases: ['沉思', '考虑', '嗯', 'think', 'pondering', 'hmm', 'considering'],
  },
  {
    word: 'proud',
    label: '得意',
    aliases: ['骄傲', '自豪', '自信', 'smug', 'confident', 'triumphant'],
  },
  {
    word: 'grateful',
    label: '感谢',
    aliases: ['谢谢', '感恩', 'thanks', 'thankful', 'thank', 'appreciate', 'appreciation'],
  },
  {
    word: 'sorry',
    label: '抱歉',
    aliases: ['对不起', '道歉', 'apologize', 'apology', 'regret'],
  },
  {
    word: 'lonely',
    label: '孤独',
    aliases: ['寂寞', '孤单', 'alone', 'solitude', 'lonesome'],
  },
  {
    word: 'jealous',
    label: '嫉妒',
    aliases: ['吃醋', '羡慕', 'envy', 'envious'],
  },
  {
    word: 'relieved',
    label: '释然',
    aliases: ['放心', '松口气', '安心', 'relief', 'relaxed', 'relaxing'],
  },
  {
    word: 'playful',
    label: '调皮',
    aliases: ['玩笑', '戏谑', '恶作剧', 'teasing', 'naughty', 'mischievous', 'silly'],
  },
  {
    word: 'calm',
    label: '平静',
    aliases: ['淡定', '冷静', 'peaceful', 'chill', 'serene', 'peace'],
  },
  {
    word: 'nervous',
    label: '紧张',
    aliases: ['焦虑', '担心', '不安', 'anxious', 'worried', 'worry', 'tense'],
  },
  {
    word: 'disgusted',
    label: '厌恶',
    aliases: ['恶心', '嫌弃', '厌恶', 'disgust', 'disgusting', 'gross', 'sick'],
  },
  {
    word: 'hopeful',
    label: '希望',
    aliases: ['希望', 'hope', 'wishing', 'wishful'],
  },
]

const WORD_SET = new Set(STICKER_EMOTIONS.map((item) => item.word))
const LABEL_BY_WORD = new Map(STICKER_EMOTIONS.map((item) => [item.word, item.label]))

/** 情绪词对应的中文释义，给提示词里列候选词用 */
export function stickerEmotionLabel(word: string): string {
  return LABEL_BY_WORD.get(word) ?? word
}

const ALIAS_TO_WORD = new Map<string, string>()
for (const item of STICKER_EMOTIONS) {
  ALIAS_TO_WORD.set(item.word, item.word)
  ALIAS_TO_WORD.set(item.label, item.word)
  for (const alias of item.aliases) ALIAS_TO_WORD.set(alias.toLowerCase(), item.word)
}

const ALIASES_BY_LENGTH = [...ALIAS_TO_WORD.entries()].sort((a, b) => b[0].length - a[0].length)

/** 把单个情绪词/中文标签归一成标准英文情绪词；不认识时返回 null */
export function normalizeStickerEmotion(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase()
  if (!cleaned) return null
  const direct = ALIAS_TO_WORD.get(cleaned)
  if (direct) return direct
  const stripped = cleaned.replace(/^[^a-z\u4e00-\u9fff]+|[^a-z\u4e00-\u9fff]+$/g, '')
  if (!stripped) return null
  return ALIAS_TO_WORD.get(stripped) ?? (WORD_SET.has(stripped) ? stripped : null)
}

/** 解析识图模型输出：允许带标点或一句短说明，从中提取第一个命中的情绪词 */
export function parseStickerEmotionOutput(raw: string): string | null {
  const direct = normalizeStickerEmotion(raw)
  if (direct) return direct
  const tokens = raw.toLowerCase().match(/[a-z]+|[\u4e00-\u9fff]+/g) ?? []
  for (const token of tokens) {
    const hit = normalizeStickerEmotion(token)
    if (hit) return hit
  }
  const lower = raw.toLowerCase()
  for (const [alias, word] of ALIASES_BY_LENGTH) {
    if (alias.length >= 2 && lower.includes(alias)) return word
  }
  return null
}

/** 从表情关键词数组里取标准情绪词；兼容历史中文标签与导入包的分类名 */
export function stickerEmotionOfKeywords(keywords: readonly string[]): string | null {
  for (const keyword of keywords) {
    const emotion = normalizeStickerEmotion(keyword)
    if (emotion) return emotion
  }
  return null
}

/** 提示词里的可用情绪清单：只列标准英文情绪词，固定按字母序保证跨轮稳定 */
export function uniqueStickerEmotions(options: ReadonlyArray<{ emotion: string }>): string[] {
  const set = new Set<string>()
  for (const option of options) {
    const emotion = normalizeStickerEmotion(option.emotion)
    if (emotion) set.add(emotion)
  }
  return [...set].sort((a, b) => a.localeCompare(b))
}
