import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')

function createHarness() {
  process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cloud-sync-home-'))
  let record
  const routes = []
  const disposers = []
  const ctx = {
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    credentials: {
      async readRecord() { return record },
      async modifyRecord(key, mutate) {
        const next = await mutate(record)
        record = next === undefined ? record : next
        return record
      },
      async deleteRecord() { record = undefined },
    },
    sessionQuery: { async listSessions() { return [] } },
    sessionData: {},
    agents: {},
    workspaceRegistry: {
      list() { return [] },
      resolveBySession() { return undefined },
      environments: {},
    },
    logger() { return { info() {} } },
  }
  return {
    ctx,
    routes,
    getRecord: () => record,
    async dispose() {
      for (const disposer of disposers) await disposer()
      try { fs.rmSync(process.env.DSH_HOME, { recursive: true, force: true }) } catch { /* ignore */ }
    },
  }
}

function callRoute(handler, method, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = new Readable({ read() {} })
    req.method = method
    req.url = pathname
    req.headers = {}
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value },
      end(chunk) {
        try { resolve({ status: this.statusCode, body: JSON.parse(String(chunk)) }) }
        catch (error) { reject(error) }
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
    if (body !== undefined) req.push(JSON.stringify(body))
    req.push(null)
  })
}

async function startMockServer(port, rootDir) {
  fs.mkdirSync(rootDir, { recursive: true })
  const child = spawn(process.execPath, [path.join(here, 'mock-webdav-server.mjs'), String(port), rootDir, 'test', 'pass'], { stdio: ['ignore', 'pipe', 'pipe'] })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mock webdav did not start')), 5000)
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('listening')) { clearTimeout(timer); resolve() }
    })
    child.once('exit', code => { clearTimeout(timer); reject(new Error('mock exited ' + code + ' ' + stderr)) })
  })
  return async () => { child.kill(); await new Promise(resolve => child.once('exit', resolve)) }
}

test('host API: test connection before saving, keep working config on failed test, save, state, reset', async () => {
  const port = 18124
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cloud-sync-api-'))
  const stopServer = await startMockServer(port, path.join(tempRoot, 'dav'))
  const harness = createHarness()
  try {
    const { apply } = await import('../index.js')
    apply(harness.ctx)
    const handler = harness.routes[0].handler
    assert.equal(harness.routes[0].path, '/api/local/dsh-cloud-sync')
    assert.equal(harness.routes[0].auth, 'required')

    const base = { url: `http://127.0.0.1:${port}/dav/`, username: 'test', password: 'pass', folder: '测试共享', deviceName: '测试A', autoPull: false }

    const failed = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/test', { ...base, password: 'wrong' })
    assert.equal(failed.status, 400)
    assert.match(failed.body.error, /认证失败|HTTP|连接/)
    assert.equal(harness.getRecord(), undefined)

    const tested = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/test', base)
    assert.equal(tested.status, 200)
    assert.equal(tested.body.ok, true)
    assert.equal(harness.getRecord(), undefined, 'testing must not write credentials')
    const testedAgain = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/test', base)
    assert.equal(testedAgain.status, 200, 'existing cloud folder must pass even when MKCOL answers 403')

    const saved = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/config', base)
    assert.equal(saved.status, 200)
    assert.equal(saved.body.state.config.hasPassword, true)
    assert.equal(saved.body.state.config.username, 'test')
    assert.equal(saved.body.state.config.folder, '测试共享')
    assert.equal(harness.getRecord().kind, 'grant')
    assert.equal(harness.getRecord().payload.password, 'pass')

    const refreshed = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/refresh', {})
    assert.equal(refreshed.status, 200)
    assert.equal(refreshed.body.state.remote.length, 0)
    assert.ok(refreshed.body.state.lastScanAt > 0)

    const state = await callRoute(handler, 'GET', '/api/local/dsh-cloud-sync/state')
    assert.equal(state.status, 200)
    assert.equal(state.body.state.config.hasPassword, true)
    assert.deepEqual(state.body.state.sessions, [])
    assert.equal(state.body.state.remote.length, 0)

    // Saving without a password keeps the stored one; clearing the passphrase is allowed and clears the cache.
    const kept = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/config', {
      url: base.url, username: 'test', folder: base.folder, deviceName: '测试B', autoPull: true, clearPassphrase: true,
    })
    assert.equal(kept.status, 200)
    assert.equal(harness.getRecord().payload.password, 'pass')
    assert.equal(harness.getRecord().payload.passphrase, '')
    assert.equal(harness.getRecord().payload.deviceName, '测试B')
    assert.equal(harness.getRecord().payload.autoPull, true)

    const reset = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/reset', {})
    assert.equal(reset.status, 200)
    assert.equal(reset.body.state.config.hasPassword, false)
    assert.equal(reset.body.state.config.username, '')
    assert.equal(harness.getRecord(), undefined)

    const emptyUpload = await callRoute(handler, 'POST', '/api/local/dsh-cloud-sync/upload', { sessionIds: [] })
    assert.equal(emptyUpload.status, 400)
  } finally {
    await harness.dispose()
    await stopServer()
    try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
