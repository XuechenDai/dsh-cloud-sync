import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { WebDavClient, WebDavError } from '../host/webdav.js'
import { encodePackage, decodePackage } from '../host/codec.js'

function createMockWebDav({ username = 'test', password = 'pass' } = {}) {
  const dirs = new Set(['/dav/'])
  const files = new Map()
  const expectedAuth = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { 'content-type': 'text/plain' })
      res.end('unauthorized')
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = decodeURIComponent(url.pathname)
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      if (req.method === 'MKCOL') {
        // Jianguoyun answers 403 for an existing collection (not the RFC's 405).
        if (dirs.has(pathname)) { res.writeHead(403); res.end(); return }
        const parent = pathname.replace(/[^/]+\/$/, '')
        if (!dirs.has(parent)) { res.writeHead(409); res.end(); return }
        dirs.add(pathname)
        res.writeHead(201); res.end(); return
      }
      if (req.method === 'PUT') {
        const parent = pathname.replace(/[^/]+$/, '')
        if (!dirs.has(parent)) { res.writeHead(409); res.end(); return }
        const existed = files.has(pathname)
        files.set(pathname, { body, modified: new Date(Date.now() + (files.size + 1) * 1000).toUTCString() })
        res.writeHead(existed ? 204 : 201); res.end(); return
      }
      if (req.method === 'GET') {
        const file = files.get(pathname)
        if (!file) { res.writeHead(404); res.end(); return }
        res.writeHead(200, { 'content-length': String(file.body.length), 'content-type': 'application/octet-stream' })
        res.end(file.body); return
      }
      if (req.method === 'DELETE') {
        if (!files.delete(pathname)) { res.writeHead(404); res.end(); return }
        res.writeHead(204); res.end(); return
      }
      if (req.method === 'PROPFIND') {
        if (!dirs.has(pathname)) { res.writeHead(404); res.end(); return }
        const entries = [...dirs].filter(dir => dir !== pathname && dir.startsWith(pathname))
          .map(dir => `<D:response><D:href>${encodeURI(dir)}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`)
        for (const [filePath, file] of files) {
          if (!filePath.startsWith(pathname) || filePath.slice(pathname.length).includes('/')) continue
          entries.push(`<D:response><D:href>${encodeURI(filePath)}</D:href><D:propstat><D:prop><D:getlastmodified>${file.modified}</D:getlastmodified><D:getcontentlength>${file.body.length}</D:getcontentlength><D:resourcetype/></D:prop></D:propstat></D:response>`)
        }
        res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
        res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${entries.join('')}</D:multistatus>`)
        return
      }
      res.writeHead(405); res.end()
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port
    resolve({ url: `http://127.0.0.1:${port}/dav/`, close: () => new Promise(r => server.close(r)) })
  }))
}

test('webdav client creates folders, overwrites, lists, downloads and deletes', async () => {
  const server = await createMockWebDav()
  try {
    const client = new WebDavClient({ baseUrl: server.url, username: 'test', password: 'pass', folder: 'DSH 云端/共享' })
    assert.deepEqual(await client.listPackageFiles(), [])
    await client.ensureFolder()
    await client.ensureFolder() // existing folder: server answers 403 to MKCOL, must still succeed
    const fileName = 'dshshare-0123456789abcdef0123.dshshare'
    assert.equal(await client.getPackage(fileName), null)
    const first = Buffer.from('first version')
    await client.putPackage(fileName, first)
    let files = await client.listPackageFiles()
    assert.equal(files.length, 1)
    assert.equal(files[0].fileName, fileName)
    assert.equal(files[0].size, first.length)
    assert.deepEqual(await client.getPackage(fileName), first)

    const second = Buffer.from('second version is longer than the first')
    await client.putPackage(fileName, second)
    files = await client.listPackageFiles()
    assert.equal(files.length, 1)
    assert.equal(files[0].size, second.length)
    assert.deepEqual(await client.getPackage(fileName), second)

    await client.deletePackage(fileName)
    assert.deepEqual(await client.listPackageFiles(), [])
    await client.deletePackage(fileName)
  } finally {
    await server.close()
  }
})

test('webdav client reports authentication failures', async () => {
  const server = await createMockWebDav()
  try {
    const client = new WebDavClient({ baseUrl: server.url, username: 'test', password: 'wrong', folder: 'x' })
    await assert.rejects(() => client.listPackageFiles(), error => error instanceof WebDavError && error.status === 401 && /认证失败/.test(error.message))
  } finally {
    await server.close()
  }
})

test('share package codec round-trips plaintext and encrypted containers', () => {
  const pkg = { format: 'dsh-cloud-sync', version: 1, title: '测试标题', session: { events: [{ seq: 0, type: 'session/title', time: 1, data: { title: '测试标题' } }] }, attachments: [] }
  const plain = decodePackage(encodePackage(pkg), undefined)
  assert.deepEqual(plain, pkg)
  const encrypted = encodePackage(pkg, '口令-123')
  assert.notDeepEqual(encrypted.subarray(0, 7), Buffer.from('DSHCS1P', 'ascii'))
  assert.deepEqual(decodePackage(encrypted, '口令-123'), pkg)
  assert.throws(() => decodePackage(encrypted, 'wrong'), /口令不正确/)
  assert.throws(() => decodePackage(encrypted, undefined), /已加密/)
})
