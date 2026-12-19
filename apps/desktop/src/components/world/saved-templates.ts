import { WorldDefinitionSchema, type WorldDefinition } from '@nenochat/shared'
import { definitionIssues } from './definition-draft'

export interface SavedWorldTemplate { name: string; definition: WorldDefinition }
type Owner = readonly [string, string]

function storageKey(owner: Owner): string {
  return `nenochat.worldTemplates.v1.${encodeURIComponent(JSON.stringify(owner))}`
}

/** Schema parsing removes unknown fields; IDs and live stock are removed explicitly. */
export function staticTemplateDefinition(input: WorldDefinition): WorldDefinition {
  const parsed = WorldDefinitionSchema.parse(input)
  if (definitionIssues(parsed).length) throw new Error('世界定义尚未通过校验')
  const locationKeys = new Map(parsed.locations.map((row, index) => [row.key, `location-${index + 1}`]))
  const definition: WorldDefinition = {
    ...parsed,
    locations: parsed.locations.map(({ id: _id, ...location }, index) => ({ ...location, key: `location-${index + 1}` })),
    businesses: parsed.businesses.map(({ id: _id, staff, products, jobs, ...business }, index) => {
      const staffKeys = new Map(staff.map((row, i) => [row.key, `staff-${i + 1}`]))
      const jobKeys = new Map(jobs.map((row, i) => [row.key, `job-${i + 1}`]))
      return {
        ...business, key: `business-${index + 1}`,
        locationKey: locationKeys.get(business.locationKey) ?? '',
        staff: staff.map(({ id: _staffId, jobKey, ...row }, i) => ({
          ...row, key: `staff-${i + 1}`, ...(jobKey ? { jobKey: jobKeys.get(jobKey) ?? '' } : {}),
        })),
        products: products.map(({ id: _productId, ...row }, i) => ({ ...row, key: `product-${i + 1}`, stock: null, onSale: true })),
        jobs: jobs.map(({ id: _jobId, staffKey, ...row }, i) => ({
          ...row, key: `job-${i + 1}`, ...(staffKey ? { staffKey: staffKeys.get(staffKey) ?? '' } : {}),
        })),
      }
    }),
  }
  if (definitionIssues(definition).length) throw new Error('世界定义尚未通过校验')
  return definition
}

export function listSavedTemplates(owner: Owner): SavedWorldTemplate[] {
  const raw = localStorage.getItem(storageKey(owner))
  if (!raw) return []
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data)) throw new Error('模板数据无法读取')
  return data.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || typeof (entry as SavedWorldTemplate).name !== 'string' || !(entry as SavedWorldTemplate).name.trim()) throw new Error('模板数据无法读取')
    const item = entry as SavedWorldTemplate
    return { name: item.name, definition: staticTemplateDefinition(item.definition) }
  })
}

export function saveWorldTemplate(owner: Owner, name: string, definition: WorldDefinition): void {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 40) throw new Error('模板名须为 1 至 40 个字')
  const templates = listSavedTemplates(owner)
  if (templates.some((item) => item.name === trimmed)) throw new Error('已有同名模板，请换个名字')
  templates.push({ name: trimmed, definition: staticTemplateDefinition(definition) })
  localStorage.setItem(storageKey(owner), JSON.stringify(templates))
}
