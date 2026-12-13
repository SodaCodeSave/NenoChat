import {
  API_PREFIX,
  IMAGE_QUALITIES,
  IMAGE_SIZES,
  type ImageGenerationSettings,
  type ImageGenerationSettingsPatch,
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

export { IMAGE_QUALITIES, IMAGE_SIZES }
