import {
  API_PREFIX,
  IMAGE_PRESETS,
  IMAGE_QUALITIES,
  IMAGE_SIZES,
  findImagePreset,
  type ImageGenerationSettings,
  type ImageGenerationSettingsPatch,
  type ImagePreset,
} from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export interface ImageGenerationPanelData {
  settings: ImageGenerationSettings
  providers: Array<{ id: string; name: string }>
}

export const imageGenerationApi = {
  load: () => http.get<ImageGenerationPanelData>(p('/image-generation')),
  save: (body: ImageGenerationSettingsPatch) =>
    http.patch<{ settings: ImageGenerationSettings }>(p('/image-generation'), body),
  test: () => http.post<{ settings: ImageGenerationSettings }>(p('/image-generation/test')),
}

export { IMAGE_PRESETS, IMAGE_QUALITIES, IMAGE_SIZES, findImagePreset }
export type { ImagePreset }
