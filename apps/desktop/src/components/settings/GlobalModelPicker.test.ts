import { describe, expect, it } from 'vitest'
import source from './GlobalModelPicker.vue?raw'
import { matchModelIcon } from '../../config/ai-providers'

describe('GlobalModelPicker', () => {
  it('一个选择框带搜索，按服务商分组列出所有模型', () => {
    expect(source).toContain('ComboboxInput')
    expect(source).toContain('ignore-filter')
    expect(source).toContain('ComboboxGroup v-for="group in filteredGroups"')
    expect(source).toContain('ComboboxLabel')
    expect(source).toContain('keyword')
    // 手动输入已移除
    expect(source).not.toContain('TextInput')
    expect(source).not.toContain('customMode')
  })

  it('同名模型在多家分别列出，选中时同时给出服务商与模型', () => {
    expect(source).toContain('value: optionValue(provider.id, model)')
    expect(source).toContain('optionValue(props.providerId, props.modelValue)')
    expect(source).toContain("emit('select', parsed)")
    expect(source).toContain('parseValue(value)')
  })

  it('服务商分组显示服务商图标，模型显示家族图标', () => {
    expect(source).toContain('matchProviderIcon(provider.name, provider.baseUrl)')
    expect(source).toContain('icon: matchModelIcon(model)')
    expect(source).toContain('<SvgIcon v-if="group.icon"')
    expect(source).toContain('<SvgIcon v-if="option.icon"')
  })

  it('模型家族图标按模型名匹配，未知模型返回空', () => {
    expect(matchModelIcon('gpt-4o-mini')).toBeTruthy()
    expect(matchModelIcon('claude-sonnet-4-5')).toBeTruthy()
    expect(matchModelIcon('deepseek-chat')).toBeTruthy()
    expect(matchModelIcon('some-random-model')).toBeNull()
  })

  it('允许清空时给出空的服务商与模型，取消对应默认项', () => {
    expect(source).toContain("emit('select', { providerId: '', model: '' })")
    expect(source).toContain('NONE_VALUE')
  })
})
