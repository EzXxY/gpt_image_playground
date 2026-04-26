import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { URL } from 'node:url'

const HOST = process.env.HOST || '0.0.0.0'
const PORT = Number(process.env.PORT || 3217)
const DEFAULT_API_TARGET = process.env.API_TARGET || 'https://anyrouter.top'
const DIST_DIR = path.resolve(process.cwd(), 'dist')
const DATA_DIR = path.resolve(process.cwd(), 'data')
const GENERATED_DIR = path.join(DATA_DIR, 'generated')
const TASKS_DIR = path.join(DATA_DIR, 'tasks')
const MAX_TASK_REQUEST_BYTES = 80 * 1024 * 1024
const MAX_INPUT_IMAGES = 16
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])

fs.mkdirSync(GENERATED_DIR, { recursive: true })
fs.mkdirSync(TASKS_DIR, { recursive: true })

const activeTasks = new Map()

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers)
  res.end(body)
}

function safeTaskId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{5,127}$/i.test(id)
}

function taskFilePath(id) {
  if (!safeTaskId(id)) throw new Error('Invalid task id')
  return path.join(TASKS_DIR, `${id}.json`)
}

function resolveFilePath(urlPath) {
  const safePath = path.normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^\.\.(\/|\\|$)/, '')
  let filePath = path.join(DIST_DIR, safePath)

  if (safePath === '/' || safePath === '.') {
    filePath = path.join(DIST_DIR, 'index.html')
  }

  if (!filePath.startsWith(DIST_DIR)) {
    return null
  }

  return filePath
}

function serveFile(res, finalPath) {
  fs.readFile(finalPath, (err, data) => {
    if (err) {
      send(res, 404, 'Not Found')
      return
    }

    const ext = path.extname(finalPath).toLowerCase()
    const baseName = path.basename(finalPath)
    const noCache = ext === '.html' || baseName === 'sw.js' || ext === '.webmanifest'
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache, no-store, must-revalidate' : 'public, max-age=31536000, immutable',
      ...(baseName === 'sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
    }
    send(res, 200, data, headers)
  })
}

function serveStatic(req, res) {
  const filePath = resolveFilePath(req.url || '/')
  if (!filePath) {
    send(res, 403, 'Forbidden')
    return
  }

  const finalPath = fs.existsSync(filePath) && fs.statSync(filePath).isFile()
    ? filePath
    : path.join(DIST_DIR, 'index.html')

  serveFile(res, finalPath)
}

function findOriginalImagePath(id) {
  const candidates = fs.readdirSync(GENERATED_DIR)
    .filter((name) => name.startsWith(`${id}.`) && !name.includes('.thumb.'))
    .sort()

  if (!candidates.length) return null
  return path.join(GENERATED_DIR, candidates[0])
}

function ensureThumbnail(filePath, id) {
  const thumbFileName = `${id}.thumb.jpg`
  const thumbFilePath = path.join(GENERATED_DIR, thumbFileName)

  if (!fs.existsSync(thumbFilePath)) {
    execFileSync('convert', [filePath, '-thumbnail', '512x512>', '-strip', '-quality', '82', thumbFilePath])
  }

  return {
    thumbServerPath: `data/generated/${thumbFileName}`,
    thumbServerUrl: `/generated/${thumbFileName}`,
    thumbMimeType: 'image/jpeg',
  }
}

function serveGenerated(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const rel = url.pathname.replace(/^\/generated\//, '')
  const safeRel = path.normalize(rel).replace(/^\.\.(\/|\\|$)/, '')
  const filePath = path.join(GENERATED_DIR, safeRel)

  if (!filePath.startsWith(GENERATED_DIR)) {
    send(res, 404, 'Not Found')
    return
  }

  if (!fs.existsSync(filePath)) {
    const thumbMatch = /^([a-f0-9]{64})\.thumb\.jpg$/i.exec(path.basename(filePath))
    if (thumbMatch) {
      const originalPath = findOriginalImagePath(thumbMatch[1])
      if (originalPath) {
        try {
          ensureThumbnail(originalPath, thumbMatch[1])
        } catch {
          send(res, 500, 'Thumbnail generation failed')
          return
        }
      }
    }
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    send(res, 404, 'Not Found')
    return
  }

  serveFile(res, filePath)
}

function normalizeBaseUrl(baseUrl) {
  const trimmed = String(baseUrl || '').trim()
  if (!trimmed) return ''

  const input = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`

  try {
    const url = new URL(input)
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    return `${url.protocol}//${url.host}`
  } catch {
    return ''
  }
}

function normalizeApiMode(value) {
  return value === 'responses' ? 'responses' : 'images'
}

function normalizeTaskParams(input = {}) {
  const quality = input.quality
  const outputFormat = input.output_format
  const moderation = input.moderation
  const nextCompression = Number(input.output_compression)
  const nextN = Number(input.n)
  const size = typeof input.size === 'string' && input.size.trim() ? input.size.trim() : 'auto'

  return {
    api_mode: normalizeApiMode(input.api_mode),
    size,
    quality: quality === 'low' || quality === 'medium' || quality === 'high' || quality === 'auto' ? quality : 'auto',
    output_format: outputFormat === 'jpeg' || outputFormat === 'webp' || outputFormat === 'png' ? outputFormat : 'png',
    output_compression: Number.isFinite(nextCompression) ? Math.max(0, Math.min(100, Math.floor(nextCompression))) : null,
    moderation: moderation === 'low' || moderation === 'auto' ? moderation : 'auto',
    n: Number.isFinite(nextN) && nextN >= 1 ? Math.floor(nextN) : 1,
  }
}

function normalizeTaskSettings(input = {}) {
  const baseUrl = normalizeBaseUrl(input.baseUrl || DEFAULT_API_TARGET) || DEFAULT_API_TARGET
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
  const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : 'gpt-image-2'
  const timeout = Number(input.timeout)

  if (!apiKey) throw new Error('API Key is required')

  return {
    baseUrl,
    apiKey,
    model,
    timeout: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 600) : 300,
  }
}

function taskPublicView(task) {
  return {
    id: task.id,
    prompt: task.prompt,
    params: task.params,
    inputImageIds: task.inputImageIds || [],
    outputImages: task.outputImages || [],
    status: task.status,
    error: task.error ?? null,
    createdAt: task.createdAt,
    finishedAt: task.finishedAt ?? null,
    elapsed: task.elapsed ?? null,
  }
}

function taskResponse(task) {
  return {
    task: taskPublicView(task),
    images: Object.values(task.imagesById || {}),
  }
}

function readTask(id) {
  const filePath = taskFilePath(id)
  if (!fs.existsSync(filePath)) return null
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function writeTask(task) {
  const filePath = taskFilePath(task.id)
  const tempPath = `${filePath}.tmp`
  fs.writeFileSync(tempPath, JSON.stringify(task, null, 2))
  fs.renameSync(tempPath, filePath)
}

function parseDataUrl(dataUrl, maxBytes = Infinity) {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(String(dataUrl || ''))
  if (!match) throw new Error('Invalid image data URL')

  const mimeType = match[1].toLowerCase()
  if (!ALLOWED_IMAGE_MIME.has(mimeType)) throw new Error('Unsupported image type')

  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.byteLength > maxBytes) throw new Error('Image too large')

  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpeg'
  const id = crypto.createHash('sha256').update(buffer).digest('hex')

  return { mimeType, ext, buffer, id }
}

function bufferToDataUrl(buffer, mimeType) {
  return `data:${mimeType};base64,${buffer.toString('base64')}`
}

async function blobToDataUrl(blob, fallbackMime) {
  const arrayBuffer = await blob.arrayBuffer()
  const mimeType = blob.type || fallbackMime
  return bufferToDataUrl(Buffer.from(arrayBuffer), mimeType)
}

async function fetchImageUrlAsDataUrl(url, fallbackMime, signal) {
  const response = await fetch(url, { cache: 'no-store', signal })
  if (!response.ok) throw new Error(`图片 URL 下载失败：HTTP ${response.status}`)
  return blobToDataUrl(await response.blob(), fallbackMime)
}

async function buildImageFormData(settings, prompt, params, inputImageDataUrls) {
  const formData = new FormData()
  formData.append('model', settings.model)
  formData.append('prompt', prompt)
  formData.append('size', params.size)
  formData.append('quality', params.quality)
  formData.append('output_format', params.output_format)
  formData.append('moderation', params.moderation)

  if (params.output_format !== 'png' && params.output_compression != null) {
    formData.append('output_compression', String(params.output_compression))
  }

  for (let i = 0; i < inputImageDataUrls.length; i++) {
    const { mimeType, ext, buffer } = parseDataUrl(inputImageDataUrls[i], 25 * 1024 * 1024)
    const blob = new Blob([buffer], { type: mimeType })
    formData.append('image[]', blob, `input-${i + 1}.${ext}`)
  }

  return formData
}

async function parseImageApiResponse(response, fallbackMime, signal) {
  const payload = await response.json()
  const data = payload.data
  if (!Array.isArray(data) || !data.length) {
    throw new Error('接口未返回图片数据')
  }

  const images = []
  for (const item of data) {
    if (item?.b64_json) {
      images.push(item.b64_json.startsWith('data:') ? item.b64_json : `data:${fallbackMime};base64,${item.b64_json}`)
      continue
    }
    if (typeof item?.url === 'string' && /^https?:\/\//i.test(item.url)) {
      images.push(await fetchImageUrlAsDataUrl(item.url, fallbackMime, signal))
    }
  }

  if (!images.length) throw new Error('接口未返回可用图片数据')
  return images
}

async function parseResponsesApiResponse(response, fallbackMime) {
  const payload = await response.json()
  const images = (payload.output || [])
    .filter((item) => item?.type === 'image_generation_call' && typeof item.result === 'string' && item.result)
    .map((item) => item.result.startsWith('data:') ? item.result : `data:${fallbackMime};base64,${item.result}`)

  if (!images.length) throw new Error('Responses API 未返回图片数据')
  return images
}

async function extractErrorMessage(response) {
  let errorMsg = `HTTP ${response.status}`
  try {
    const errJson = await response.json()
    if (errJson?.error?.message) errorMsg = errJson.error.message
    else if (errJson?.message) errorMsg = errJson.message
  } catch {
    try {
      errorMsg = await response.text()
    } catch {
      /* ignore */
    }
  }
  return errorMsg
}

async function callUpstreamImageApi({ settings, prompt, params, inputImageDataUrls }) {
  const isEdit = inputImageDataUrls.length > 0
  const mimeMap = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }
  const mime = mimeMap[params.output_format] || 'image/png'
  const requestHeaders = {
    Authorization: `Bearer ${settings.apiKey}`,
    'Cache-Control': 'no-store, no-cache, max-age=0',
    Pragma: 'no-cache',
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), settings.timeout * 1000)

  try {
    let response
    const baseUrl = normalizeBaseUrl(settings.baseUrl)
    if (!baseUrl) throw new Error('Invalid API base URL')

    if (params.api_mode === 'responses') {
      const content = [{ type: 'input_text', text: prompt || ' ' }]
      for (const dataUrl of inputImageDataUrls) {
        content.push({ type: 'input_image', image_url: dataUrl, detail: 'high' })
      }

      const tool = {
        type: 'image_generation',
        size: params.size,
        quality: params.quality,
        moderation: params.moderation,
        output_format: params.output_format,
        ...(params.output_format !== 'png' && params.output_compression != null ? { output_compression: params.output_compression } : {}),
        ...(isEdit ? { action: 'edit' } : {}),
      }

      const body = {
        model: settings.model,
        input: [{ role: 'user', content }],
        tools: [tool],
        ...(!isEdit && params.n > 1 ? { n: params.n } : {}),
      }

      response = await fetch(`${baseUrl}/v1/responses`, {
        method: 'POST',
        headers: { ...requestHeaders, 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(body),
        signal: controller.signal,
      })

      if (!response.ok) throw new Error(await extractErrorMessage(response))
      return parseResponsesApiResponse(response, mime)
    }

    if (isEdit) {
      const formData = await buildImageFormData(settings, prompt, params, inputImageDataUrls)
      response = await fetch(`${baseUrl}/v1/images/edits`, {
        method: 'POST',
        headers: requestHeaders,
        cache: 'no-store',
        body: formData,
        signal: controller.signal,
      })
    } else {
      const body = {
        model: settings.model,
        prompt,
        size: params.size,
        quality: params.quality,
        output_format: params.output_format,
        moderation: params.moderation,
        ...(params.output_format !== 'png' && params.output_compression != null ? { output_compression: params.output_compression } : {}),
        ...(params.n > 1 ? { n: params.n } : {}),
      }

      response = await fetch(`${baseUrl}/v1/images/generations`, {
        method: 'POST',
        headers: { ...requestHeaders, 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    }

    if (!response.ok) throw new Error(await extractErrorMessage(response))
    return parseImageApiResponse(response, mime, controller.signal)
  } finally {
    clearTimeout(timeoutId)
  }
}

function saveImageFromDataUrl(dataUrl, source = 'generated') {
  const { mimeType, ext, buffer, id } = parseDataUrl(dataUrl, 32 * 1024 * 1024)
  const fileName = `${id}.${ext}`
  const filePath = path.join(GENERATED_DIR, fileName)
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, buffer)
  }

  const thumb = ensureThumbnail(filePath, id)

  return {
    id,
    mimeType,
    serverPath: `data/generated/${fileName}`,
    serverUrl: `/generated/${fileName}`,
    createdAt: Date.now(),
    source,
    ...thumb,
  }
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(payload)
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function createTaskRecord({ taskId, prompt, params, inputImages }) {
  const now = Date.now()
  const imagesById = {}
  const inputImageIds = []

  for (const image of inputImages) {
    const stored = saveImageFromDataUrl(image.dataUrl, 'upload')
    imagesById[stored.id] = stored
    inputImageIds.push(stored.id)
  }

  return {
    id: taskId,
    prompt,
    params,
    inputImageIds,
    outputImages: [],
    status: 'running',
    error: null,
    createdAt: now,
    finishedAt: null,
    elapsed: null,
    imagesById,
  }
}

async function processTask(taskId) {
  const job = activeTasks.get(taskId)
  if (!job) return

  try {
    const task = readTask(taskId)
    if (!task) throw new Error('Task not found')

    const images = await callUpstreamImageApi({
      settings: job.settings,
      prompt: task.prompt,
      params: task.params,
      inputImageDataUrls: job.inputImages.map((img) => img.dataUrl),
    })

    const outputIds = []
    for (const dataUrl of images) {
      const stored = saveImageFromDataUrl(dataUrl, 'generated')
      task.imagesById[stored.id] = stored
      outputIds.push(stored.id)
    }

    task.outputImages = outputIds
    task.status = 'done'
    task.error = null
    task.finishedAt = Date.now()
    task.elapsed = task.finishedAt - task.createdAt
    writeTask(task)
  } catch (error) {
    const task = readTask(taskId)
    if (task) {
      task.status = 'error'
      task.error = error instanceof Error ? error.message : String(error)
      task.finishedAt = Date.now()
      task.elapsed = task.finishedAt - task.createdAt
      writeTask(task)
    }
  } finally {
    activeTasks.delete(taskId)
  }
}

function markInterruptedTasks() {
  for (const name of fs.readdirSync(TASKS_DIR)) {
    if (!name.endsWith('.json')) continue
    const filePath = path.join(TASKS_DIR, name)
    try {
      const task = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      if (task.status === 'running') {
        task.status = 'error'
        task.error = '任务在服务重启时中断，请重新提交'
        task.finishedAt = Date.now()
        task.elapsed = task.finishedAt - task.createdAt
        writeTask(task)
      }
    } catch {
      /* ignore broken task file */
    }
  }
}

async function createTask(req, res) {
  try {
    const body = await readJsonBody(req, MAX_TASK_REQUEST_BYTES)
    const taskId = body?.taskId
    if (!safeTaskId(taskId)) {
      send(res, 400, JSON.stringify({ error: 'Invalid task id' }), { 'Content-Type': 'application/json; charset=utf-8' })
      return
    }

    const existing = readTask(taskId)
    if (existing) {
      send(res, 200, JSON.stringify(taskResponse(existing)), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' })
      return
    }

    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
    const params = normalizeTaskParams(body?.params || {})
    const settings = normalizeTaskSettings(body?.settings || {})
    const inputImages = Array.isArray(body?.inputImages) ? body.inputImages.slice(0, MAX_INPUT_IMAGES) : []

    if (!prompt && inputImages.length === 0) {
      send(res, 400, JSON.stringify({ error: '请输入提示词或添加参考图' }), { 'Content-Type': 'application/json; charset=utf-8' })
      return
    }

    const normalizedInputImages = inputImages.map((item, index) => {
      if (!item || typeof item.dataUrl !== 'string') throw new Error(`Invalid input image at index ${index}`)
      parseDataUrl(item.dataUrl, 20 * 1024 * 1024)
      return { dataUrl: item.dataUrl }
    })

    const task = createTaskRecord({
      taskId,
      prompt,
      params,
      inputImages: normalizedInputImages,
    })
    writeTask(task)

    activeTasks.set(taskId, {
      settings,
      inputImages: normalizedInputImages,
    })
    setImmediate(() => {
      processTask(taskId).catch((error) => {
        console.error('[task] process failed', taskId, error)
      })
    })

    send(res, 202, JSON.stringify(taskResponse(task)), {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache',
    })
  } catch (error) {
    send(res, 400, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache',
    })
  }
}

function getTask(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const parts = url.pathname.split('/').filter(Boolean)
  const taskId = parts[2]

  if (!safeTaskId(taskId)) {
    send(res, 400, JSON.stringify({ error: 'Invalid task id' }), { 'Content-Type': 'application/json; charset=utf-8' })
    return
  }

  const task = readTask(taskId)
  if (!task) {
    send(res, 404, JSON.stringify({ error: 'Task not found' }), { 'Content-Type': 'application/json; charset=utf-8' })
    return
  }

  send(res, 200, JSON.stringify(taskResponse(task)), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
  })
}

function proxyApi(req, res) {
  const targetUrl = new URL(req.url || '/', DEFAULT_API_TARGET)
  const client = targetUrl.protocol === 'https:' ? https : http

  const headers = { ...req.headers, host: targetUrl.host }
  delete headers['content-length']

  const proxyReq = client.request(targetUrl, {
    method: req.method,
    headers,
  }, (proxyRes) => {
    const responseHeaders = { ...proxyRes.headers }
    responseHeaders['access-control-allow-origin'] = req.headers.origin || '*'
    responseHeaders['access-control-allow-credentials'] = 'true'
    responseHeaders['access-control-allow-methods'] = 'GET,POST,PUT,DELETE,OPTIONS'
    responseHeaders['access-control-allow-headers'] = req.headers['access-control-request-headers'] || '*'

    res.writeHead(proxyRes.statusCode || 502, responseHeaders)
    proxyRes.pipe(res)
  })

  proxyReq.on('error', (error) => {
    send(res, 502, JSON.stringify({ error: error.message }), {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': req.headers.origin || '*',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*',
    })
  })

  req.pipe(proxyReq)
}

markInterruptedTasks()

const server = http.createServer((req, res) => {
  const url = req.url || '/'

  if (req.method === 'POST' && url === '/api/tasks') {
    void createTask(req, res)
    return
  }

  if (req.method === 'GET' && /^\/api\/tasks\/[^/]+$/.test(url.split('?')[0])) {
    getTask(req, res)
    return
  }

  if (url.startsWith('/generated/')) {
    serveGenerated(req, res)
    return
  }

  if (url.startsWith('/v1/')) {
    if (req.method === 'OPTIONS') {
      send(res, 204, '', {
        'Access-Control-Allow-Origin': req.headers.origin || '*',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*',
        'Access-Control-Max-Age': '43200',
      })
      return
    }

    proxyApi(req, res)
    return
  }

  serveStatic(req, res)
})

server.listen(PORT, HOST, () => {
  console.log(`[server] listening on http://${HOST}:${PORT}`)
  console.log(`[server] proxying /v1/* -> ${DEFAULT_API_TARGET}`)
  console.log(`[server] task api ready at /api/tasks`)
})
