/**
 * Minimal WebDAV client for one folder: MKCOL, PROPFIND Depth 1, PUT, GET, DELETE.
 * Uses node:http/https with dedicated Agents (not global fetch) so requests are
 * not silently sent through a dead HTTP(S)_PROXY inherited by the DSH process.
 * Tested against a local WebDAV-compatible mock and designed for Jianguoyun
 * (https://dav.jianguoyun.com/dav/).
 */
import http from 'node:http'
import https from 'node:https'

export class WebDavError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'WebDavError'
    this.status = status
  }
}

const PROPFIND_BODY = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<d:propfind xmlns:d="DAV:">',
  '  <d:prop><d:getlastmodified/><d:getcontentlength/><d:resourcetype/></d:prop>',
  '</d:propfind>',
].join('')

async function discard(res) {
  try { await res.arrayBuffer() } catch { /* ignore */ }
}

function decodeXmlEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function normalizeFolder(folder) {
  const segments = []
  for (const rawSegment of String(folder ?? '').split(/[\\/]+/)) {
    const segment = rawSegment.trim()
    if (!segment || segment === '.') continue
    if (segment === '..') throw new Error('云端文件夹不能包含 ..')
    segments.push(segment)
  }
  return segments
}

export class WebDavClient {
  constructor({ baseUrl, username, password, folder }) {
    if (!baseUrl) throw new Error('缺少 WebDAV 地址')
    let parsed
    try { parsed = new URL(String(baseUrl).trim()) } catch { throw new Error('WebDAV 地址格式不正确') }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('WebDAV 地址必须以 http:// 或 https:// 开头')
    parsed.hash = ''
    parsed.search = ''
    if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
    this.baseUrl = parsed.toString()
    this.username = String(username ?? '')
    this.password = String(password ?? '')
    this.segments = normalizeFolder(folder)
    // Dedicated agents do not inherit NODE_USE_ENV_PROXY's global proxyAgent.
    this.httpAgent = new http.Agent({ keepAlive: false })
    this.httpsAgent = new https.Agent({ keepAlive: false })
  }

  authHeader() {
    return 'Basic ' + Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64')
  }

  folderUrl() {
    if (this.segments.length === 0) return this.baseUrl
    return this.baseUrl + this.segments.map(encodeURIComponent).join('/') + '/'
  }

  fileUrl(fileName) {
    return this.folderUrl() + encodeURIComponent(fileName)
  }

  async request(urlString, init = {}, timeoutMs = 45000) {
    const target = new URL(urlString)
    const transport = target.protocol === 'https:' ? https : http
    const agent = target.protocol === 'https:' ? this.httpsAgent : this.httpAgent
    const headers = {
      Authorization: this.authHeader(),
      ...(init.headers ?? {}),
    }
    const body = init.body
    if (body !== undefined && body !== null) {
      const size = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body))
      if (!Object.keys(headers).some(name => name.toLowerCase() === 'content-length')) headers['Content-Length'] = String(size)
    }
    return await new Promise((resolve, reject) => {
      let settled = false
      const fail = error => {
        if (settled) return
        settled = true
        const message = error?.name === 'TimeoutError' || error?.name === 'AbortError'
          ? '连接云端超时，请检查网络或 WebDAV 地址'
          : `无法连接云端：${error?.message ?? String(error)}`
        reject(new WebDavError(message, 0))
      }
      let req
      try {
        req = transport.request(target, { method: init.method ?? 'GET', headers, agent }, res => {
          const chunks = []
          res.on('data', chunk => chunks.push(chunk))
          res.on('error', fail)
          res.on('end', () => {
            if (settled) return
            settled = true
            const buffer = Buffer.concat(chunks)
            resolve({
              status: res.statusCode ?? 0,
              ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
              body: buffer,
              async arrayBuffer() {
                return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
              },
              async text() { return buffer.toString('utf8') },
            })
          })
        })
      } catch (error) {
        fail(error)
        return
      }
      req.setTimeout(timeoutMs, () => {
        const error = new Error('timeout')
        error.name = 'TimeoutError'
        req.destroy(error)
      })
      req.on('error', fail)
      if (init.signal) {
        const abort = () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          req.destroy(error)
        }
        if (init.signal.aborted) abort()
        else init.signal.addEventListener('abort', abort, { once: true })
      }
      if (body !== undefined && body !== null) req.write(body)
      req.end()
    })
  }

  static statusMessage(status) {
    if (status === 401) return '坚果云认证失败，请检查账号和应用密码（以及 WebDAV 地址）'
    if (status === 403) return '坚果云拒绝了请求（HTTP 403）：请检查账号、应用密码，或云端文件夹是否可写'
    if (status === 404) return '云端路径不存在'
    if (status === 409) return '云端目录不存在'
    if (status === 507) return '云端空间不足'
    return `云端请求失败（HTTP ${status}）`
  }

  async probeCollection(url) {
    const res = await this.request(url, {
      method: 'PROPFIND',
      headers: {
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: PROPFIND_BODY,
    })
    await discard(res)
    return res.status
  }

  async ensureFolder() {
    let prefix = this.baseUrl
    for (const segment of this.segments) {
      prefix += encodeURIComponent(segment) + '/'
      // Probe before MKCOL: Jianguoyun answers 403 (not the RFC's 405) when
      // MKCOL names an existing collection, and 409 when an intermediate
      // collection is missing, so an unconditional MKCOL is unreliable.
      const existing = await this.probeCollection(prefix)
      if ([200, 207].includes(existing)) continue
      if (![404, 409].includes(existing)) {
        throw new WebDavError(WebDavClient.statusMessage(existing), existing)
      }
      const res = await this.request(prefix, { method: 'MKCOL' })
      const status = res.status
      await discard(res)
      if ([200, 201, 204, 301, 302].includes(status)) continue
      if (status === 403 || status === 405) {
        // Some servers still report 403/405 for an existing collection: confirm
        // with a depth-0 probe instead of mistaking it for an auth failure.
        const check = await this.probeCollection(prefix)
        if ([200, 207].includes(check)) continue
      }
      throw new WebDavError(WebDavClient.statusMessage(status), status)
    }
  }

  async listPackageFiles() {
    const res = await this.request(this.folderUrl(), {
      method: 'PROPFIND',
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: PROPFIND_BODY,
      redirect: 'follow',
    })
    if (res.status === 404) { await discard(res); return [] }
    if (![200, 207].includes(res.status)) {
      await discard(res)
      throw new WebDavError(WebDavClient.statusMessage(res.status), res.status)
    }
    const xml = await res.text()
    return this.parsePropfind(xml)
  }

  parsePropfind(xml) {
    const files = new Map()
    const responseRe = /<(?:[A-Za-z0-9]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?response>/g
    let match
    while ((match = responseRe.exec(xml)) !== null) {
      const block = match[1]
      const hrefMatch = block.match(/<(?:[A-Za-z0-9]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?href>/i)
      if (!hrefMatch) continue
      const href = decodeXmlEntities(hrefMatch[1].trim())
      let pathname
      try { pathname = new URL(href, this.folderUrl()).pathname } catch { continue }
      if (pathname.endsWith('/')) continue
      const rawName = pathname.split('/').filter(Boolean).pop() ?? ''
      let fileName
      try { fileName = decodeURIComponent(rawName) } catch { fileName = rawName }
      if (!fileName.endsWith('.dshshare')) continue
      const lastModified = block.match(/<(?:[A-Za-z0-9]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?getlastmodified>/i)?.[1]?.trim() ?? ''
      const lengthText = block.match(/<(?:[A-Za-z0-9]+:)?getcontentlength\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?getcontentlength>/i)?.[1]?.trim() ?? '0'
      const size = Number.parseInt(lengthText, 10)
      files.set(fileName, { fileName, lastModified, size: Number.isFinite(size) ? size : 0 })
    }
    return [...files.values()]
  }

  async putPackage(fileName, buffer) {
    const res = await this.request(this.fileUrl(fileName), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(buffer.length),
      },
      body: buffer,
    }, 180000)
    await discard(res)
    if (![200, 201, 204].includes(res.status)) {
      throw new WebDavError(WebDavClient.statusMessage(res.status), res.status)
    }
  }

  async getPackage(fileName, timeoutMs = 180000) {
    const res = await this.request(this.fileUrl(fileName), { method: 'GET' }, timeoutMs)
    if (res.status === 404) { await discard(res); return null }
    if (res.status !== 200) {
      await discard(res)
      throw new WebDavError(WebDavClient.statusMessage(res.status), res.status)
    }
    return Buffer.from(await res.arrayBuffer())
  }

  async deletePackage(fileName) {
    const res = await this.request(this.fileUrl(fileName), { method: 'DELETE' })
    await discard(res)
    if (![200, 202, 204, 404].includes(res.status)) {
      throw new WebDavError(WebDavClient.statusMessage(res.status), res.status)
    }
  }
}
