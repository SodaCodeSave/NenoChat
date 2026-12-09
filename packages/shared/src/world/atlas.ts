/**
 * World Atlas：城镇概览。
 *
 * 与「世界状态」的区别：
 * - 概览只放**不随时间变**的事实（镇上有什么地方、哪家店卖什么、谁在那儿做事），
 *   放在稳定前缀里，随缓存命中，几乎不额外花钱；
 * - 状态放「你此刻在哪、在做什么、见到谁」，每轮都变，只能放请求末尾。
 *
 * 没有这块，角色只知道脚下这一格，用户说「去河岸咖啡」时她连这个名字都没见过。
 */

export interface WorldAtlasPlace {
  name: string
  kind: 'business' | 'public' | 'home' | string
  description?: string
}

export interface WorldAtlasShop {
  name: string
  /** 已经是人话，如「07:00-21:00」或「全天营业」 */
  hours: string
  /** 在售商品名 */
  sells: string[]
  /** 看店的人 */
  keeper?: string
}

export interface WorldAtlasPerson {
  name: string
  /** 身份，如「咖啡师」 */
  title: string
  /** 归属，如「河岸咖啡」 */
  where?: string
}

export interface WorldAtlasInput {
  worldName: string
  places: WorldAtlasPlace[]
  shops: WorldAtlasShop[]
  people: WorldAtlasPerson[]
  budgetTokens: number
}

export interface WorldAtlasRender {
  text: string
  /** 被预算裁掉的条目数，便于测试断言 */
  dropped: number
}

/** 粗估 token：中文按字符数，英文按 4 字符 1 token 的折中值 */
function roughTokens(text: string): number {
  return Math.ceil(text.length / 2)
}

const KIND_LABEL: Record<string, string> = {
  business: '店铺',
  public: '公共区域',
  home: '住处',
}

/**
 * 按详细程度渲染。level 越大越省字：
 * 0 地点带描述、店带商品、人带归属；1 去掉地点描述；2 去掉商品清单；3 只留名字与身份。
 */
function composeLines(input: WorldAtlasInput, level: number): string[] {
  const lines: string[] = [`【你住的镇子】${input.worldName}`]

  if (input.places.length > 0) {
    const places = input.places
      .map((place) => {
        const kind = KIND_LABEL[place.kind] ?? '地方'
        return level === 0 && place.description
          ? `${place.name}（${kind}，${place.description}）`
          : `${place.name}（${kind}）`
      })
      .join('、')
    lines.push(`地方：${places}`)
  }

  if (input.shops.length > 0) {
    const shops = input.shops
      .map((shop) => {
        const parts = [level === 3 ? shop.name : `${shop.name} ${shop.hours}`]
        if (level <= 2 && shop.sells.length > 0) parts.push(`卖${shop.sells.join('、')}`)
        if (level <= 2 && shop.keeper) parts.push(`看店的是${shop.keeper}`)
        return parts.join('，')
      })
      .join('；')
    lines.push(`店：${shops}`)
  }

  if (input.people.length > 0) {
    const people = input.people
      .map((person) =>
        level === 3 || !person.where
          ? `${person.name}（${person.title}）`
          : `${person.name}（${person.where}·${person.title}）`,
      )
      .join('、')
    lines.push(`人：${people}`)
  }

  lines.push('上面是镇上确有其事的地方和人。用户提到它们时照这个说，不要另编地名或人名。')
  return lines
}

/**
 * 渲染城镇概览。
 * 先整体降级省字，再从尾部砍条目：地点最可省（工具能查），人最不可省（用户要的就是名字）。
 */
export function renderWorldAtlas(input: WorldAtlasInput): WorldAtlasRender {
  let dropped = 0
  const over = (lines: string[]): boolean => roughTokens(lines.join('\n')) > input.budgetTokens

  let level = 0
  let lines = composeLines(input, level)
  while (level < 3 && over(lines)) {
    level += 1
    lines = composeLines(input, level)
  }

  // 降级到底还超预算：从最可省的一类开始砍
  const places = [...input.places]
  const shops = [...input.shops]
  const people = [...input.people]

  while (over(lines)) {
    if (places.length > 1) {
      places.pop()
      dropped += 1
    } else if (shops.length > 0) {
      shops.pop()
      dropped += 1
    } else if (people.length > 0) {
      people.pop()
      dropped += 1
    } else {
      break
    }
    lines = composeLines({ ...input, places, shops, people }, level)
  }

  return { text: lines.join('\n'), dropped }
}
