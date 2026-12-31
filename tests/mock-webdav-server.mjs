import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const port = Number(process.argv[2] ?? 18123)
const rootDir = path.resolve(process.argv[3] ?? path.join(process.env.TEMP ?? '.', 'dsh-cloud-sync-mockdav'))
const username = process.argv[4] ?? 'test'
const password = process.argv[5] ?? 'pass'
const prefix = '/dav/'
const expectedAuth = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')

fs.mkdirSync(rootDir, { recursive: true })

function safePath(pathname) {
  const decoded = decodeURIComponent(pathname)
  if (!decoded.startsWith(prefix)) return null
  const rel = decoded.slice(prefix.length)
  const abs = path.resolve(rootDir, rel)
  const rootAbs = path.resolve(rootDir)
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null
  return abs
}

const server = http.createServer((req, res) => {
  if (req.headers.authorization !== expectedAuth) {
    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('unauthorized')
    return
  }
  const url = new URL(req.url ?? '/', 'http://localhost')
  const abs = safePath(url.pathname)
  if (!abs) { res.writeHead(400); res.end(); return }
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    try {
      const isDir = fs.existsSync(abs) && fs.statSync(abs).isDirectory()
      if (req.method === 'MKCOL') {
        // Jianguoyun answers 403 for an existing collection (not the RFC's 405).
        if (fs.existsSync(abs)) { res.writeHead(403); res.end(); return }
        fs.mkdirSync(abs)
        res.writeHead(201); res.end(); return
      }
      if (req.method === 'PUT') {
        if (!fs.existsSync(path.dirname(abs))) { res.writeHead(409); res.end(); return }
        const existed = fs.existsSync(abs)
        fs.writeFileSync(abs, body)
        res.writeHead(existed ? 204 : 201); res.end(); return
      }
      if (req.method === 'GET') {
        if (!fs.existsSync(abs) || isDir) { res.writeHead(404); res.end(); return }
        const data = fs.readFileSync(abs)
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(data.length) })
        res.end(data); return
      }
      if (req.method === 'DELETE') {
        if (!fs.existsSync(abs) || isDir) { res.writeHead(404); res.end(); return }
        fs.unlinkSync(abs)
        res.writeHead(204); res.end(); return
      }
      if (req.method === 'PROPFIND') {
        if (!isDir) { res.writeHead(404); res.end(); return }
        const entries = []
        for (const name of fs.readdirSync(abs)) {
          const child = path.join(abs, name)
          const stat = fs.statSync(child)
          const href = encodeURI(url.pathname.endsWith('/') ? url.pathname : url.pathname + '/') + encodeURIComponent(name) + (stat.isDirectory() ? '/' : '')
          entries.push(`<D:response><D:href>${href}</D:href><D:propstat><D:prop><D:getlastmodified>${stat.mtime.toUTCString()}</D:getlastmodified><D:getcontentlength>${stat.isDirectory() ? 0 : stat.size}</D:getcontentlength><D:resourcetype>${stat.isDirectory() ? '<D:collection/>' : ''}</D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`)
        }
        res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
        res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${entries.join('')}</D:multistatus>`); return
      }
      res.writeHead(405); res.end()
    } catch (error) {
      res.writeHead(500); res.end(String(error))
    }
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`mock webdav listening on http://127.0.0.1:${port}/dav/ root=${rootDir}`)
})
