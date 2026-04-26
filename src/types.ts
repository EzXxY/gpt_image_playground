import { normalizeBaseUrl } from './lib/devProxy'

// ===== 设置 =====

export interface AppSettings {
  baseUrl: string
  apiKey: string
  model: string
  timeout: number
}

// ===== 任务参数 =====

export type ApiMode = 'images' | 'responses'

export function normalizeApiMode(value: unknown): ApiMode {
  return value === 'responses' ? 'responses' : 'images'
}

export function getApiModeLabel(value: unknown): string {
  return normalizeApiMode(value) === 'responses' ? 'Responses API' : 'Images API'
}

export const API_MODE_OPTIONS: Array<{ label: string; value: ApiMode }> = [
  { label: 'Images API', value: 'images' },
  { label: 'Responses API', value: 'responses' },
]

const DEFAULT_TIMEOUT = 300
const DEFAULT_BASE_URL = normalizeBaseUrl(import.meta.env.VITE_DEFAULT_API_URL?.trim() || 'https://api.openai.com')
const DEFAULT_API_KEY = import.meta.env.VITE_DEFAULT_API_KEY?.trim() || ''
const DEFAULT_MODEL = import.meta.env.VITE_DEFAULT_MODEL?.trim() || 'gpt-image-2'
const DEFAULT_API_MODE = normalizeApiMode(import.meta.env.VITE_DEFAULT_API_MODE || 'responses')

export function resolveAppSettings(input?: Partial<AppSettings> | null): AppSettings {
  const rawApiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : ''
  const useDefaultProfile = !rawApiKey || rawApiKey === DEFAULT_API_KEY
  const nextTimeout = Number(input?.timeout)

  return {
    baseUrl: useDefaultProfile
      ? DEFAULT_BASE_URL
      : normalizeBaseUrl(typeof input?.baseUrl === 'string' ? input.baseUrl.trim() : DEFAULT_BASE_URL) || DEFAULT_BASE_URL,
    apiKey: rawApiKey || DEFAULT_API_KEY,
    model: useDefaultProfile
      ? DEFAULT_MODEL
      : typeof input?.model === 'string' && input.model.trim()
        ? input.model.trim()
        : DEFAULT_MODEL,
    timeout: Number.isFinite(nextTimeout) && nextTimeout > 0 ? nextTimeout : DEFAULT_TIMEOUT,
  }
}

export const DEFAULT_SETTINGS: AppSettings = resolveAppSettings()

export function maskDefaultSettings(input?: Partial<AppSettings> | null): AppSettings {
  const resolved = resolveAppSettings(input)

  return {
    baseUrl: resolved.baseUrl === DEFAULT_SETTINGS.baseUrl ? '' : resolved.baseUrl,
    apiKey: resolved.apiKey === DEFAULT_SETTINGS.apiKey ? '' : resolved.apiKey,
    model: resolved.model === DEFAULT_SETTINGS.model ? '' : resolved.model,
    timeout: resolved.timeout,
  }
}

export interface TaskParams {
  api_mode: ApiMode
  size: string
  quality: 'auto' | 'low' | 'medium' | 'high'
  output_format: 'png' | 'jpeg' | 'webp'
  output_compression: number | null
  moderation: 'auto' | 'low'
  n: number
}

export function resolveTaskParams(input?: Partial<TaskParams> | null): TaskParams {
  const quality = input?.quality
  const outputFormat = input?.output_format
  const moderation = input?.moderation
  const nextCompression = Number(input?.output_compression)
  const nextN = Number(input?.n)

  return {
    api_mode: normalizeApiMode(input?.api_mode ?? DEFAULT_API_MODE),
    size: typeof input?.size === 'string' && input.size.trim() ? input.size.trim() : 'auto',
    quality:
      quality === 'low' || quality === 'medium' || quality === 'high' || quality === 'auto'
        ? quality
        : 'auto',
    output_format:
      outputFormat === 'jpeg' || outputFormat === 'webp' || outputFormat === 'png'
        ? outputFormat
        : 'png',
    output_compression:
      Number.isFinite(nextCompression)
        ? Math.max(0, Math.min(100, Math.floor(nextCompression)))
        : null,
    moderation: moderation === 'low' || moderation === 'auto' ? moderation : 'auto',
    n: Number.isFinite(nextN) && nextN >= 1 ? Math.floor(nextN) : 1,
  }
}

export const DEFAULT_PARAMS: TaskParams = resolveTaskParams({ api_mode: DEFAULT_API_MODE })

// ===== 输入图片（UI 层面） =====

export interface InputImage {
  /** IndexedDB image store 的 id（SHA-256 hash） */
  id: string
  /** data URL，用于预览 */
  dataUrl: string
}

// ===== 任务记录 =====

export type TaskStatus = 'running' | 'done' | 'error'

export interface TaskRecord {
  id: string
  prompt: string
  params: TaskParams
  /** 输入图片的 image store id 列表 */
  inputImageIds: string[]
  /** 输出图片的 image store id 列表 */
  outputImages: string[]
  status: TaskStatus
  error: string | null
  createdAt: number
  finishedAt: number | null
  /** 总耗时毫秒 */
  elapsed: number | null
}

// ===== IndexedDB 存储的图片 =====

export interface StoredImage {
  id: string
  dataUrl?: string
  serverUrl?: string
  serverPath?: string
  thumbServerUrl?: string
  thumbServerPath?: string
  mimeType?: string
  thumbMimeType?: string
  /** 图片首次存储时间（ms） */
  createdAt?: number
  /** 图片来源：用户上传 / API 生成 */
  source?: 'upload' | 'generated'
}

// ===== API 请求体 =====

export interface ImageGenerationRequest {
  model: string
  prompt: string
  size: string
  quality: string
  output_format: string
  moderation: string
  output_compression?: number
  n?: number
}

// ===== API 响应 =====

export interface ImageResponseItem {
  b64_json?: string
  url?: string
}

export interface ImageApiResponse {
  data: ImageResponseItem[]
}

// ===== 导出数据 =====

/** ZIP manifest.json 格式 */
export interface ExportData {
  version: number
  exportedAt: string
  settings: AppSettings
  params?: Partial<TaskParams>
  tasks: TaskRecord[]
  /** imageId → 图片信息 */
  imageFiles: Record<string, {
    path: string
    createdAt?: number
    source?: 'upload' | 'generated'
  }>
}
