<script setup lang="ts">
export type SettingPreviewKind =
  | 'theme'
  | 'accent'
  | 'font'
  | 'navLabels'
  | 'avatarPosition'
  | 'conversationActive'
  | 'messageStyle'
  | 'inputStyle'
  | 'linkDisplay'
  | 'thinkingAnimation'

withDefaults(
  defineProps<{
    kind: SettingPreviewKind
    value: string | boolean
    /** 主题色预设的色值，缺省时跟随当前主题色 */
    color?: string
  }>(),
  { color: '' },
)

const fonts: Record<string, string> = {
  sans: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  serif: "Georgia, 'Songti SC', 'SimSun', serif",
  kai: "'KaiTi', '楷体', serif",
  custom: 'var(--font-user, system-ui)',
}
</script>

<template>
  <svg viewBox="0 0 48 30" class="h-[30px] w-[48px] shrink-0" aria-hidden="true" focusable="false">
    <template v-if="kind === 'theme'">
      <rect
        x="0.5"
        y="0.5"
        width="47"
        height="29"
        :fill="value === 'dark' ? '#151515' : '#fcfcfb'"
        :stroke="value === 'dark' ? '#3a3a36' : '#d9d5cd'"
      />
      <rect x="0" y="0" :width="value === 'system' ? 24 : 48" height="6" :fill="value === 'dark' ? '#0b0b0a' : '#efedea'" />
      <rect
        v-if="value === 'system'"
        x="24"
        y="0"
        width="24"
        height="6"
        fill="#0b0b0a"
      />
      <rect
        x="4"
        y="10"
        width="17"
        height="3"
        rx="1.5"
        :fill="value === 'dark' ? '#3a3a36' : '#ddd9d1'"
      />
      <rect
        x="4"
        y="17"
        width="12"
        height="3"
        rx="1.5"
        :fill="value === 'dark' ? '#3a3a36' : '#ddd9d1'"
      />
      <rect x="27" y="10" width="17" height="3" rx="1.5" :fill="value === 'dark' ? '#5865f2' : '#2f6bff'" />
      <rect
        v-if="value === 'system'"
        x="24"
        y="0"
        width="0.6"
        height="30"
        fill="#8c8a83"
      />
    </template>

    <template v-else-if="kind === 'accent'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <rect x="0" y="0" width="48" height="6" fill="var(--rail)" />
      <rect x="4" y="10" width="13" height="3" rx="1.5" fill="var(--selected)" />
      <rect x="4" y="17" width="10" height="3" rx="1.5" fill="var(--selected)" />
      <rect x="28" y="10" width="16" height="10" rx="3" :fill="color || 'var(--accent)'" />
      <rect x="31" y="14" width="10" height="2" rx="1" fill="var(--surface)" opacity="0.9" />
    </template>

    <template v-else-if="kind === 'font'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <text
        x="24"
        y="20"
        text-anchor="middle"
        font-size="17"
        fill="var(--text-strong)"
        :style="{ fontFamily: fonts[String(value)] ?? fonts.sans }"
      >
        Aa
      </text>
      <rect x="7" y="24" width="34" height="1.5" rx="0.75" fill="var(--selected)" />
    </template>

    <template v-else-if="kind === 'navLabels'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <rect x="0" y="0" :width="value ? 15 : 9" height="30" fill="var(--rail)" />
      <template v-if="value">
        <rect x="3" y="5" width="3" height="3" rx="1" fill="var(--accent)" />
        <rect x="8" y="5.5" width="5" height="2" rx="1" fill="var(--muted)" />
        <rect x="3" y="13" width="3" height="3" rx="1" fill="var(--muted)" />
        <rect x="8" y="13.5" width="5" height="2" rx="1" fill="var(--muted)" />
        <rect x="3" y="21" width="3" height="3" rx="1" fill="var(--muted)" />
        <rect x="8" y="21.5" width="5" height="2" rx="1" fill="var(--muted)" />
      </template>
      <template v-else>
        <rect x="3" y="5" width="3" height="3" rx="1" fill="var(--accent)" />
        <rect x="3" y="13" width="3" height="3" rx="1" fill="var(--muted)" />
        <rect x="3" y="21" width="3" height="3" rx="1" fill="var(--muted)" />
      </template>
      <rect x="19" y="5" width="24" height="2.5" rx="1.25" fill="var(--selected)" />
      <rect x="19" y="12" width="18" height="2.5" rx="1.25" fill="var(--selected)" />
      <rect x="19" y="19" width="21" height="2.5" rx="1.25" fill="var(--selected)" />
    </template>

    <template v-else-if="kind === 'avatarPosition'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <rect x="0" y="0" width="15" height="30" fill="var(--rail)" />
      <circle :cx="7.5" :cy="value === 'top' ? 7 : 23" r="3.5" fill="var(--accent)" />
      <template v-if="value === 'top'">
        <rect x="3" y="14" width="9" height="2" rx="1" fill="var(--muted)" />
        <rect x="3" y="19" width="9" height="2" rx="1" fill="var(--muted)" />
      </template>
      <template v-else>
        <rect x="3" y="5" width="9" height="2" rx="1" fill="var(--muted)" />
        <rect x="3" y="10" width="9" height="2" rx="1" fill="var(--muted)" />
        <rect x="3" y="15" width="9" height="2" rx="1" fill="var(--muted)" />
      </template>
      <rect x="19" y="7" width="24" height="2.5" rx="1.25" fill="var(--selected)" />
      <rect x="19" y="14" width="17" height="2.5" rx="1.25" fill="var(--selected)" />
      <rect x="19" y="21" width="21" height="2.5" rx="1.25" fill="var(--selected)" />
    </template>

    <template v-else-if="kind === 'conversationActive'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <rect x="3" y="4" width="42" height="9" rx="2" :fill="value === 'accent' ? 'var(--accent)' : 'var(--selected)'" />
      <circle cx="8" cy="8.5" r="2.5" :fill="value === 'accent' ? 'var(--accent-text)' : 'var(--muted)'" />
      <rect x="13" y="6.5" width="16" height="1.8" rx="0.9" :fill="value === 'accent' ? 'var(--accent-text)' : 'var(--text-strong)'" opacity="0.85" />
      <rect x="13" y="9.8" width="11" height="1.4" rx="0.7" :fill="value === 'accent' ? 'var(--accent-text)' : 'var(--muted)'" opacity="0.7" />
      <rect x="3" y="15" width="42" height="9" rx="2" fill="var(--surface-2)" />
      <circle cx="8" cy="19.5" r="2.5" fill="var(--muted)" opacity="0.6" />
      <rect x="13" y="17.5" width="18" height="1.8" rx="0.9" fill="var(--selected)" />
      <rect x="13" y="20.8" width="12" height="1.4" rx="0.7" fill="var(--selected)" opacity="0.7" />
    </template>

    <template v-else-if="kind === 'messageStyle'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <template v-if="value === 'qq'">
        <rect x="4" y="5" width="22" height="7" rx="3" fill="var(--surface-2)" />
        <rect x="7" y="8" width="14" height="1.5" rx="0.75" fill="var(--muted)" />
        <rect x="22" y="17" width="22" height="7" rx="3" fill="var(--accent)" />
        <rect x="25" y="20" width="14" height="1.5" rx="0.75" fill="var(--surface)" opacity="0.9" />
      </template>
      <template v-else-if="value === 'simple'">
        <rect x="4" y="6" width="17" height="2" rx="1" fill="var(--selected)" />
        <rect x="4" y="11" width="11" height="2" rx="1" fill="var(--selected)" opacity="0.6" />
        <rect x="25" y="17" width="19" height="7" rx="3" fill="var(--accent)" />
        <rect x="28" y="20" width="13" height="1.5" rx="0.75" fill="var(--surface)" opacity="0.9" />
      </template>
      <template v-else>
        <circle cx="5" cy="7" r="2.5" fill="var(--muted)" />
        <rect x="10" y="5.5" width="11" height="2.5" rx="1.25" fill="var(--text-strong)" opacity="0.75" />
        <rect x="23" y="6" width="6" height="1.5" rx="0.75" fill="var(--muted)" />
        <rect x="10" y="11" width="20" height="2" rx="1" fill="var(--selected)" />
        <rect x="10" y="16" width="14" height="2" rx="1" fill="var(--selected)" opacity="0.6" />
        <circle cx="43" cy="24" r="2.5" fill="var(--accent)" />
        <rect x="24" y="23" width="16" height="2" rx="1" fill="var(--accent)" opacity="0.8" />
      </template>
    </template>

    <template v-else-if="kind === 'inputStyle'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <template v-if="value === 'capsule'">
        <rect x="3" y="9" width="42" height="12" rx="6" fill="var(--surface-2)" stroke="var(--border)" />
        <circle cx="9" cy="15" r="3" fill="var(--surface-3)" />
        <path d="M7.5 15h3M9 13.5v3" stroke="var(--muted)" stroke-width="0.8" stroke-linecap="round" />
        <rect x="15" y="14" width="12" height="2" rx="1" fill="var(--muted)" opacity="0.6" />
        <circle cx="39" cy="15" r="3.5" fill="var(--accent)" />
      </template>
      <template v-else>
        <rect x="3" y="2" width="42" height="17" rx="3" fill="var(--surface-2)" stroke="var(--border)" />
        <rect x="7" y="7" width="15" height="2" rx="1" fill="var(--muted)" opacity="0.6" />
        <circle cx="7" cy="24" r="2" fill="var(--muted)" />
        <circle cx="13" cy="24" r="2" fill="var(--muted)" />
        <circle cx="19" cy="24" r="2" fill="var(--muted)" />
        <rect x="35" y="22.5" width="9" height="3" rx="1.5" fill="var(--accent)" opacity="0.7" />
      </template>
    </template>

    <template v-else-if="kind === 'linkDisplay'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <template v-if="value === 'card'">
        <rect x="4" y="5" width="40" height="20" rx="3" fill="var(--surface-2)" stroke="var(--border)" />
        <rect x="7" y="8" width="14" height="14" rx="2" fill="var(--accent-soft)" />
        <circle cx="14" cy="15" r="3" fill="var(--accent)" opacity="0.5" />
        <rect x="24" y="9" width="16" height="2.5" rx="1.25" fill="var(--text-strong)" opacity="0.75" />
        <rect x="24" y="14" width="13" height="2" rx="1" fill="var(--muted)" />
        <rect x="24" y="19" width="9" height="2" rx="1" fill="var(--muted)" opacity="0.6" />
      </template>
      <template v-else>
        <rect x="4" y="12" width="7" height="7" rx="1.5" fill="var(--accent)" />
        <circle cx="7.5" cy="15.5" r="2" fill="var(--surface)" opacity="0.9" />
        <rect x="14" y="14" width="28" height="3" rx="1.5" fill="var(--accent)" opacity="0.75" />
      </template>
    </template>

    <template v-else-if="kind === 'thinkingAnimation'">
      <rect x="0.5" y="0.5" width="47" height="29" fill="var(--surface)" stroke="var(--border)" />
      <template v-if="value === 'wave'">
        <rect x="17" y="13" width="2" height="5" rx="1" fill="var(--accent)" />
        <rect x="20.5" y="11" width="2" height="9" rx="1" fill="var(--accent)" />
        <rect x="24" y="9" width="2" height="13" rx="1" fill="var(--accent)" />
        <rect x="27.5" y="11" width="2" height="9" rx="1" fill="var(--accent)" />
        <rect x="31" y="13" width="2" height="5" rx="1" fill="var(--accent)" />
      </template>
      <template v-else-if="value === 'dots'">
        <circle cx="19" cy="15" r="2.5" fill="var(--accent)" />
        <circle cx="24" cy="15" r="2.5" fill="var(--accent)" opacity="0.7" />
        <circle cx="29" cy="15" r="2.5" fill="var(--accent)" opacity="0.4" />
      </template>
      <template v-else-if="value === 'particles'">
        <circle cx="24" cy="15" r="2" fill="var(--accent)" />
        <circle cx="19" cy="11" r="1.6" fill="var(--accent)" opacity="0.55" />
        <circle cx="29" cy="11" r="1.6" fill="var(--accent)" opacity="0.55" />
        <circle cx="18" cy="18" r="1.6" fill="var(--accent)" opacity="0.4" />
        <circle cx="30" cy="18" r="1.6" fill="var(--accent)" opacity="0.4" />
        <circle cx="24" cy="9" r="1.6" fill="var(--accent)" opacity="0.7" />
        <circle cx="24" cy="21" r="1.6" fill="var(--accent)" opacity="0.3" />
      </template>
      <template v-else>
        <rect x="19" y="10" width="3" height="3" rx="0.5" fill="var(--accent)" />
        <rect x="23" y="10" width="3" height="3" rx="0.5" fill="var(--accent)" opacity="0.5" />
        <rect x="27" y="10" width="3" height="3" rx="0.5" fill="var(--accent)" opacity="0.25" />
        <rect x="19" y="14" width="3" height="3" rx="0.5" fill="var(--accent)" opacity="0.5" />
        <rect x="23" y="14" width="3" height="3" rx="0.5" fill="var(--accent)" />
        <rect x="27" y="14" width="3" height="3" rx="0.5" fill="var(--accent)" opacity="0.5" />
        <rect x="19" y="18" width="3" height="3" rx="0.5" fill="var(--accent)" opacity="0.25" />
        <rect x="23" y="18" width="3" height="3" rx="0.5" fill="var(--accent)" opacity="0.5" />
        <rect x="27" y="18" width="3" height="3" rx="0.5" fill="var(--accent)" />
      </template>
    </template>
  </svg>
</template>
