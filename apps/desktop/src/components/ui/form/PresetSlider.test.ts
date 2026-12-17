import { describe, expect, it } from 'vitest'
import source from './PresetSlider.vue?raw'

describe('PresetSlider 预设进度条', () => {
  it('一档一个节点，节点位置按档位下标均分轨道', () => {
    expect(source).toContain('v-for="(step, index) in steps"')
    expect(source).toContain('left: `${position}%`')
    expect(source).toContain('const position = maxIndex.value === 0 ? 0 : (index / maxIndex.value) * 100')
  })

  it('填充区按主题色渐变，并用 clip-path 按档位宽度裁切', () => {
    // 渐变两端都从 --accent 派生，换主题色不用改组件
    expect(source).toContain('backgroundColor: \'var(--accent)\'')
    expect(source).toContain('color-mix(in oklab, var(--accent) 72%, #ffffff)')
    expect(source).toContain('clipPath: `inset(0 ${100 - percent.value}% 0 0 round 999px)`')
  })

  it('拖动只是选档：对外抛的是档位值，不是下标', () => {
    expect(source).toContain('const step = props.steps[index]')
    expect(source).toContain('model.value = step.value')
  })

  it('手填的值没命中档位时显示「自定义」，拇指吸附到最接近的档', () => {
    expect(source).toContain('const matchedIndex = computed(() => props.steps.findIndex((step) => step.value === model.value))')
    expect(source).toContain('const thumbIndex = computed(() => {')
    expect(source).toContain("return `当前 ${current}`")
    expect(source).toContain(": '自定义'")
  })

  it('支持紧凑尺寸与自定义值的单位', () => {
    expect(source).toContain('compact?: boolean')
    expect(source).toContain('unit?: string')
    expect(source).toContain('compact ? \'h-5\' : \'h-7\'')
    expect(source).toContain('compact ? \'h-7 w-7\' : \'h-9 w-9\'')
  })

  it('圆钮与档位节点带缓动，切换档位时始终有过渡', () => {
    expect(source).toContain('class="preset-thumb block rounded-full')
    expect(source).toContain('class="preset-dot absolute top-1/2 h-[5px] w-[5px]')
    expect(source).toContain("index <= thumbIndex ? 'preset-dot--on bg-white/85' : 'bg-text/30'")
    expect(source).not.toContain('slider-live')
  })

  it('滑杆可键盘操作，读屏能念出当前档位名', () => {
    expect(source).toContain('aria-label="ariaLabel || undefined"')
    expect(source).toContain(':aria-valuetext="title"')
  })
})
