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
const GENERATED_DIR = path.resolve(process.cwd(), 'data/generated')

fs.mkdirSync(GENERATED_DIR, { recursive: true })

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

function serveGenerated(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const rel = url.pathname.replace(/^\/generated\//, '')
  const safeRel = path.normalize(rel).replace(/^\.\.(\/|\\|$)/, '')
  const filePath = path.join(GENERATED_DIR, safeRel)
  if (!filePath.startsWith(GENERATED_DIR) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    send(res, 404, 'Not Found')
    return
  }

  serveFile(res, filePath)
}

function parseDataUrl(dataUrl) {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(dataUrl)
  if (!match) {
    throw new Error('Invalid image data URL')
  }

  const mimeType = match[1]
  const base64 = match[2]
  const ext = mimeType.split('/')[1]?.toLowerCase() || 'png'
  const buffer = Buffer.from(base64, 'base64')
  const id = crypto.createHash('sha256').update(buffer).digest('hex')

  return { mimeType, ext, buffer, id }
}

function ensureThumbnail(filePath, id) {
  const thumbFileName = `${id}.thumb.png`
  const thumbFilePath = path.join(GENERATED_DIR, thumbFileName)

  if (!fs.existsSync(thumbFilePath)) {
    execFileSync('convert', [filePath, '-thumbnail', '640x640>', '-strip', thumbFilePath])
  }

  return {
    thumbFileName,
    thumbFilePath,
    thumbServerPath: `data/generated/${thumbFileName}`,
    thumbServerUrl: `/generated/${thumbFileName}`,
    thumbMimeType: 'image/png',
  }
}

function saveGeneratedImages(req, res) {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', async () => {
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const images = Array.isArray(payload?.images) ? payload.images : []
      const items = []

      for (const image of images) {
        if (!image || typeof image.dataUrl !== 'string') continue
        const { mimeType, ext, buffer, id } = parseDataUrl(image.dataUrl)
        const fileName = `${id}.${ext}`
        const filePath = path.join(GENERATED_DIR, fileName)
        if (!fs.existsSync(filePath)) {
          fs.writeFileSync(filePath, buffer)
        }

        const thumb = ensureThumbnail(filePath, id)

        items.push({
          id,
          mimeType,
          serverPath: `data/generated/${fileName}`,
          serverUrl: `/generated/${fileName}`,
          createdAt: Date.now(),
          ...thumb,
        })
      }

      send(res, 200, JSON.stringify({ items }), {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache',
      })
    } catch (error) {
      send(res, 400, JSON.stringify({ error: error.message || String(error) }), {
        'Content-Type': 'application/json; charset=utf-8',
      })
    }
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

const server = http.createServer((req, res) => {
  const url = req.url || '/'

  if (url === '/__local_images/save' && req.method === 'POST') {
    saveGeneratedImages(req, res)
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
})
