/**
 * DSH cloud session sync — Host half.
 *
 * Shares selected root sessions as `.dshshare` packages in a WebDAV folder and
 * imports packages from other machines as new local sessions. Credentials live
 * in the DSH credential record `dsh-cloud-sync/webdav`; sync bookkeeping lives
 * in `$DSH_HOME/dsh-cloud-sync/state.json`.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { WebDavClient, WebDavError } from './host/webdav.js'
import { PACKAGE_FORMAT, PACKAGE_VERSION, decodePackage, encodePackage } from './host/codec.js'

export const name = 'dsh-cloud-sync'
export const inject = ['webServer', 'credentials', 'sessionQuery', 'sessionData', 'agents', 'workspaceRegistry']

const API_BASE = '/api/local/dsh-cloud-sync'
const CRED_KEY = 'dsh-cloud-sync/webdav'
const DEFAULT_URL = 'https://dav.jianguoyun.com/dav/'
const PACKAGE_SUFFIX = '.dshshare'
const FILE_NAME_RE = /^dshshare-[0-9a-f]{20}\.dshshare$/
const MAX_ATTACHMENT_BYTES = 80 * 1024 * 1024
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024

class UserError extends Error {}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function shortId(id) {
  const text = String(id ?? '')
  return (text.startsWith('session-') ? text.slice(8) : text).slice(0, 8)
}

function fileStem(id) {
  return 'dshshare-' + sha256Hex(Buffer.from(String(id), 'utf8')).slice(0, 20) + PACKAGE_SUFFIX
}

function titleFromEvents(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event && event.type === 'session/title' && typeof event.data?.title === 'string' && event.data.title.trim() !== '') {
      return event.data.title.trim()
    }
  }
  for (const event of events) {
    if (!event || event.type !== 'user/message') continue
    const content = event.data?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
        const text = block.text.replace(/\s+/g, ' ').trim()
        return text.length > 60 ? text.slice(0, 60) + '…' : text
      }
    }
  }
  return ''
}

function hasOpenTurn(events) {
  let open = false
  for (const event of events) {
    if (!event) continue
    if (event.type === 'turn/start') open = true
    else if (event.type === 'turn/end') open = false
  }
  return open
}

function isEventPrefix(prefix, full) {
  if (prefix.length > full.length) return false
  for (let index = 0; index < prefix.length; index++) {
    if (!isDeepStrictEqual(prefix[index], full[index])) return false
  }
  return true
}

function lineageOfPackage(pkg) {
  if (typeof pkg.lineageId === 'string' && pkg.lineageId !== '') return pkg.lineageId
  if (typeof pkg.session?.originalId === 'string' && pkg.session.originalId !== '') return pkg.session.originalId
  return ''
}

function safeAttachmentName(name) {
  return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\') && !name.includes('\0')
}

export function apply(ctx) {
  const dshHome = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh')
  const stateDir = path.join(dshHome, 'dsh-cloud-sync')
  const stateFile = path.join(stateDir, 'state.json')
  const attachmentsRoot = path.join(dshHome, 'attachments', 'v1')
  fs.mkdirSync(stateDir, { recursive: true })

  const log = (...parts) => {
    try { ctx.logger?.(name)?.info?.(parts.join(' ')) } catch { /* logging must not fail an operation */ }
  }

  function defaultState() {
    return {
      version: 1,
      deviceId: randomUUID(),
      imported: {},
      shared: {},
      remoteCache: {},
      titleHints: {},
      lineages: {},
      lastScanAt: null,
      lastAutoPull: null,
    }
  }

  function readState() {
    try {
      const raw = fs.readFileSync(stateFile, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        return {
          ...defaultState(),
          ...parsed,
          imported: parsed.imported && typeof parsed.imported === 'object' ? parsed.imported : {},
          shared: parsed.shared && typeof parsed.shared === 'object' ? parsed.shared : {},
          remoteCache: parsed.remoteCache && typeof parsed.remoteCache === 'object' ? parsed.remoteCache : {},
          titleHints: parsed.titleHints && typeof parsed.titleHints === 'object' ? parsed.titleHints : {},
          lineages: parsed.lineages && typeof parsed.lineages === 'object' ? parsed.lineages : {},
          deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId !== '' ? parsed.deviceId : randomUUID(),
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        try {
          fs.renameSync(stateFile, stateFile + '.corrupt-' + Date.now())
        } catch { /* ignore */ }
        log('状态文件无法读取，已重新开始:', errorText(error))
      }
    }
    return defaultState()
  }

  function writeState(state) {
    fs.mkdirSync(stateDir, { recursive: true })
    const temp = stateFile + '.tmp-' + process.pid
    fs.writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
    try {
      fs.renameSync(temp, stateFile)
    } catch {
      fs.copyFileSync(temp, stateFile)
      try { fs.unlinkSync(temp) } catch { /* ignore */ }
    }
  }

  // Persist the device identity immediately so it survives restarts even before the first sync.
  if (!fs.existsSync(stateFile)) writeState(readState())

  let queue = Promise.resolve()
  function exclusive(task) {
    const run = queue.then(task, task)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  function defaultConfig() {
    return {
      url: DEFAULT_URL,
      username: '',
      password: '',
      folder: 'DSH云端共享',
      deviceName: os.hostname(),
      passphrase: '',
      autoPull: true,
    }
  }

  async function loadConfig() {
    const record = await ctx.credentials.readRecord(CRED_KEY)
    const payload = record && record.kind === 'grant' && record.payload && typeof record.payload === 'object' ? record.payload : {}
    return { ...defaultConfig(), ...payload }
  }

  async function saveConfig(patch) {
    await ctx.credentials.modifyRecord(CRED_KEY, async (current) => {
      const previous = current && current.kind === 'grant' && current.payload && typeof current.payload === 'object' ? current.payload : {}
      return { kind: 'grant', payload: { ...previous, ...patch } }
    })
  }

  function publicConfig(config) {
    return {
      url: config.url,
      username: config.username,
      hasPassword: typeof config.password === 'string' && config.password !== '',
      folder: config.folder,
      deviceName: config.deviceName,
      passphraseSet: typeof config.passphrase === 'string' && config.passphrase !== '',
      autoPull: config.autoPull !== false,
    }
  }

  function makeClient(config) {
    if (!config.url || !config.username || !config.password) {
      throw new UserError('请先填写并保存坚果云 WebDAV 连接设置（地址、账号、应用密码）')
    }
    try {
      return new WebDavClient({
        baseUrl: config.url,
        username: config.username,
        password: config.password,
        folder: config.folder,
      })
    } catch (error) {
      throw new UserError(errorText(error))
    }
  }

  function eligibleRootSessions(records) {
    const subagentParents = new Set()
    for (const record of records) {
      if (record.header?.origin === 'subagent' && record.header.parentSession) subagentParents.add(record.header.parentSession)
    }
    return records.filter(record => {
      const header = record.header
      if (!header || !header.id) return false
      if (header.parentSession || header.origin || header.isSeeded) return false
      if (subagentParents.has(header.id)) return false
      return true
    })
  }

  async function listLocalSessions(state) {
    const records = await ctx.sessionQuery.listSessions()
    const eligible = eligibleRootSessions(records)
    const sessions = []
    for (const record of eligible) {
      const header = record.header
      let workspace = null
      try { workspace = ctx.workspaceRegistry.resolveBySession(header.id) } catch { workspace = null }
      const shared = state.shared?.[header.id]
      const hint = state.titleHints?.[header.id]
      sessions.push({
        id: header.id,
        // Titles and activity times are filled from the browser's live session catalog,
        // which already holds them and avoids re-reading every log on the Host. Newly
        // imported sessions also carry a title hint recorded at import time.
        title: (hint && typeof hint.title === 'string' && hint.title !== '') ? hint.title : `未命名会话 ${shortId(header.id)}`,
        workspaceId: workspace?.id ?? null,
        workspaceTitle: workspace?.title ?? '未分组',
        cwd: header.cwd ?? '',
        createdAt: header.createdAt ?? 0,
        updatedAt: (hint && Number.isFinite(hint.updatedAt)) ? hint.updatedAt : (header.createdAt ?? 0),
        importedFrom: (hint && typeof hint.importedFrom === 'string' && hint.importedFrom !== '') ? hint.importedFrom : null,
        shared: shared
          ? { fileName: shared.fileName, uploadedAt: shared.uploadedAt ?? 0, eventCount: shared.eventCount ?? 0 }
          : null,
      })
    }
    sessions.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    return sessions
  }

  function decorateRemote(entry, state) {
    const imported = state.imported?.[entry.fileName] ?? null
    const isOwn = Boolean(entry.originDeviceId) && entry.originDeviceId === state.deviceId
    let status = 'new'
    if (entry.error) status = 'error'
    else if (isOwn) status = 'own'
    else if (!imported) status = 'new'
    else if (entry.sha256 && imported.sha256 && entry.sha256 !== imported.sha256) status = 'update'
    else if (!entry.sha256 || !imported.sha256) status = imported.eventCount === entry.eventCount ? 'imported' : 'update'
    else status = 'imported'
    return {
      fileName: entry.fileName,
      title: entry.title || '未命名会话',
      sourceDevice: entry.sourceDevice || '未知设备',
      workspaceTitle: entry.workspaceTitle || '',
      createdAt: entry.createdAt ?? 0,
      updatedAt: entry.updatedAt ?? entry.createdAt ?? 0,
      eventCount: entry.eventCount ?? 0,
      attachmentCount: entry.attachmentCount ?? 0,
      size: entry.size ?? 0,
      sha256: entry.sha256 ?? '',
      status,
      isOwn,
      error: entry.error ?? null,
      imported: imported
        ? {
            sha256: imported.sha256 ?? '',
            importedAt: imported.importedAt ?? 0,
            localSessionId: imported.localSessionId ?? '',
            eventCount: imported.eventCount ?? 0,
          }
        : null,
    }
  }

  function remoteList(state) {
    return Object.values(state.remoteCache ?? {})
      .map(entry => decorateRemote(entry, state))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  }

  async function buildUiState() {
    const [config, state] = await Promise.all([loadConfig(), Promise.resolve(readState())])
    const sessions = await listLocalSessions(state)
    const workspaces = ctx.workspaceRegistry.list().map(workspace => ({ id: workspace.id, title: workspace.title }))
    return {
      config: publicConfig(config),
      sessions,
      workspaces,
      remote: remoteList(state),
      lastScanAt: state.lastScanAt ?? null,
      lastAutoPull: state.lastAutoPull ?? null,
    }
  }

  function summarizePackage(pkg, buffer) {
    const header = pkg.session?.header ?? {}
    const events = Array.isArray(pkg.session?.events) ? pkg.session.events : []
    const lastEventTime = events.length ? Number(events[events.length - 1]?.time) : NaN
    return {
      title: typeof pkg.title === 'string' && pkg.title !== '' ? pkg.title : (titleFromEvents(events) || '未命名会话'),
      workspaceTitle: typeof pkg.meta?.workspaceTitle === 'string' ? pkg.meta.workspaceTitle : '',
      createdAt: Number.isFinite(pkg.createdAt) ? pkg.createdAt : Date.now(),
      updatedAt: Number.isFinite(lastEventTime) ? lastEventTime : (Number.isFinite(pkg.updatedAt) ? pkg.updatedAt : Date.now()),
      eventCount: events.length,
      attachmentCount: Array.isArray(pkg.attachments) ? pkg.attachments.length : 0,
      sourceDevice: typeof pkg.source?.deviceName === 'string' && pkg.source.deviceName !== '' ? pkg.source.deviceName : '未知设备',
      originDeviceId: typeof pkg.source?.deviceId === 'string' ? pkg.source.deviceId : '',
      sourceSessionId: typeof pkg.session?.originalId === 'string' ? pkg.session.originalId : (header.id ?? ''),
      size: buffer.length,
    }
  }

  async function doScanRemote(client, config, state) {
    await client.ensureFolder()
    const files = await client.listPackageFiles()
    const nextCache = {}
    for (const file of files) {
      const previous = state.remoteCache?.[file.fileName]
      if (previous && !previous.error && previous.lastModified === file.lastModified && previous.size === file.size && previous.sha256) {
        nextCache[file.fileName] = previous
        continue
      }
      try {
        const buffer = await client.getPackage(file.fileName)
        if (!buffer) continue
        const pkg = decodePackage(buffer, config.passphrase || undefined)
        const meta = summarizePackage(pkg, buffer)
        nextCache[file.fileName] = {
          fileName: file.fileName,
          lastModified: file.lastModified,
          size: file.size,
          sha256: sha256Hex(buffer),
          ...meta,
        }
      } catch (error) {
        nextCache[file.fileName] = {
          fileName: file.fileName,
          lastModified: file.lastModified,
          size: file.size,
          sha256: previous?.sha256 ?? '',
          originDeviceId: previous?.originDeviceId ?? '',
          error: errorText(error),
        }
      }
    }
    state.remoteCache = nextCache
    state.lastScanAt = Date.now()
    return state
  }

  async function resolveTargetWorkspace(workspaceId) {
    if (typeof workspaceId === 'string' && workspaceId !== '') {
      const workspace = ctx.workspaceRegistry.get(workspaceId)
      if (!workspace) throw new UserError('目标工作区不存在，请刷新后重新选择')
      return workspace
    }
    const dir = path.join(dshHome, 'workspaces', '云端共享')
    await fsp.mkdir(dir, { recursive: true })
    let realDir = dir
    try { realDir = await fsp.realpath(dir) } catch { /* keep the configured path */ }
    let workspace = await ctx.workspaceRegistry.resolveByPath(realDir)
    if (!workspace) workspace = await ctx.workspaceRegistry.create(realDir, '云端共享')
    return workspace
  }

  function validateRelativeAttachmentPath(root, relativePath) {
    if (typeof relativePath !== 'string' || relativePath === '') throw new UserError('附件路径无效')
    const absolute = path.resolve(root, relativePath)
    const rootResolved = path.resolve(root)
    if (absolute !== rootResolved && !absolute.startsWith(rootResolved + path.sep)) {
      throw new UserError('附件路径超出本地附件目录')
    }
    return absolute
  }

  async function restoreAttachments(attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) return 0
    let restored = 0
    for (const attachment of attachments) {
      if (!attachment || typeof attachment !== 'object') throw new UserError('会话包中的附件记录无效')
      if (typeof attachment.attachmentId !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(attachment.attachmentId)) {
        throw new UserError('会话包中的附件标识无效')
      }
      const hex = attachment.attachmentId.slice(7)
      let bytes
      try { bytes = Buffer.from(String(attachment.data ?? ''), 'base64') } catch { throw new UserError('会话包中的附件数据无法解码') }
      if (sha256Hex(bytes) !== hex) throw new UserError('会话包中的附件校验失败（内容与标识不一致）')

      const targets = []
      if (attachment.kind === 'image') {
        targets.push(validateRelativeAttachmentPath(attachmentsRoot, attachment.path))
      } else if (attachment.kind === 'file') {
        targets.push(validateRelativeAttachmentPath(attachmentsRoot, attachment.objectPath))
        targets.push(validateRelativeAttachmentPath(attachmentsRoot, attachment.refPath))
      } else {
        throw new UserError('会话包中的附件类型不受支持')
      }
      for (const target of targets) {
        await fsp.mkdir(path.dirname(target), { recursive: true })
        let exists = false
        try { await fsp.access(target); exists = true } catch { exists = false }
        if (!exists) {
          await fsp.writeFile(target, bytes)
          restored += 1
        }
      }
    }
    return restored
  }

  async function collectAttachments(events) {
    const found = new Map()
    const visit = (value, depth) => {
      if (depth > 16 || value === null || typeof value !== 'object') return
      if (Array.isArray(value)) {
        for (const item of value) visit(item, depth + 1)
        return
      }
      const id = value.attachmentId
      if (typeof id === 'string' && /^sha256:[0-9a-f]{64}$/.test(id)) {
        if (typeof value.mediaType === 'string' && typeof value.width === 'number' && typeof value.height === 'number') {
          found.set('image:' + id, { kind: 'image', attachmentId: id })
        } else if (typeof value.name === 'string' && typeof value.bytes === 'number') {
          if (safeAttachmentName(value.name)) found.set('file:' + id + ':' + value.name, { kind: 'file', attachmentId: id, name: value.name })
        }
      }
      for (const key of Object.keys(value)) visit(value[key], depth + 1)
    }
    visit(events, 0)

    const list = []
    let totalBytes = 0
    for (const item of found.values()) {
      const hex = item.attachmentId.slice(7)
      const prefix = hex.slice(0, 2)
      if (item.kind === 'image') {
        const rel = path.posix.join('objects', prefix, hex)
        let buffer
        try { buffer = await fsp.readFile(path.join(attachmentsRoot, 'objects', prefix, hex)) } catch { continue }
        if (totalBytes + buffer.length > MAX_ATTACHMENT_BYTES) {
          throw new UserError('该会话引用的附件总大小超过 80MB，暂不支持云端分享；可以改用「下载 Session 日志」导出')
        }
        totalBytes += buffer.length
        list.push({ kind: 'image', attachmentId: item.attachmentId, path: rel, data: buffer.toString('base64') })
      } else {
        const objectRel = path.posix.join('file-objects', prefix, hex)
        const refRel = path.posix.join('files', prefix, hex, item.name)
        let buffer
        try { buffer = await fsp.readFile(path.join(attachmentsRoot, 'file-objects', prefix, hex)) }
        catch { try { buffer = await fsp.readFile(path.join(attachmentsRoot, 'files', prefix, hex, item.name)) } catch { continue } }
        if (totalBytes + buffer.length > MAX_ATTACHMENT_BYTES) {
          throw new UserError('该会话引用的附件总大小超过 80MB，暂不支持云端分享；可以改用「下载 Session 日志」导出')
        }
        totalBytes += buffer.length
        list.push({ kind: 'file', attachmentId: item.attachmentId, objectPath: objectRel, refPath: refRel, data: buffer.toString('base64') })
      }
    }
    return list
  }

  async function buildPackage(sessionId, config, state) {
    const records = await ctx.sessionQuery.listSessions()
    const eligible = eligibleRootSessions(records)
    const record = eligible.find(item => item.header.id === sessionId)
    if (!record) throw new UserError('该会话暂不支持分享（它可能是分叉、子代理会话、含子代理的会话，或已被移除）')

    const snapshot = await ctx.sessionQuery.readSession(sessionId)
    const header = snapshot.session
    const events = snapshot.events
    if (!header || header.id !== sessionId) throw new UserError('读取会话失败')
    if (snapshot.inheritedEventCount !== 0) throw new UserError('该会话包含继承前缀，暂不支持分享')
    if (header.parentSession || header.origin || header.isSeeded) throw new UserError('该会话是分叉或子会话，暂不支持分享')
    if (!Array.isArray(events) || events.length === 0) throw new UserError('该会话没有可分享的事件')
    for (let index = 0; index < events.length; index++) {
      if (!events[index] || events[index].seq !== index) throw new UserError('会话日志序号不连续，暂不支持分享')
    }
    if (hasOpenTurn(events)) throw new UserError('该会话正在运行或上一轮尚未结束，请等本轮结束后再分享。')

    const attachments = await collectAttachments(events)
    const title = titleFromEvents(events) || `未命名会话 ${shortId(sessionId)}`
    let workspace = null
    try { workspace = ctx.workspaceRegistry.resolveBySession(sessionId) } catch { workspace = null }
    const lastEventTime = Number(events[events.length - 1]?.time)
    const now = Date.now()
    let lineageId = sessionId
    for (const [lineage, localId] of Object.entries(state.lineages ?? {})) {
      if (localId === sessionId) { lineageId = lineage; break }
    }
    return {
      format: PACKAGE_FORMAT,
      version: PACKAGE_VERSION,
      lineageId,
      createdAt: now,
      updatedAt: Number.isFinite(lastEventTime) ? lastEventTime : now,
      title,
      meta: {
        title,
        workspaceTitle: workspace?.title ?? '',
        eventCount: events.length,
        dshVersion: '0.4.0-rc.2',
      },
      source: {
        deviceId: state.deviceId,
        deviceName: config.deviceName || os.hostname(),
        platform: process.platform,
      },
      session: {
        originalId: sessionId,
        header,
        inheritedEventCount: 0,
        events,
      },
      attachments,
    }
  }

  function validatePackage(pkg) {
    if (!pkg || typeof pkg !== 'object') throw new UserError('会话包内容无效')
    const events = pkg.session?.events
    if (!Array.isArray(events) || events.length === 0) throw new UserError('会话包不包含可导入的事件')
    for (let index = 0; index < events.length; index++) {
      const event = events[index]
      if (!event || typeof event !== 'object' || event.seq !== index || typeof event.type !== 'string' || typeof event.time !== 'number') {
        throw new UserError('会话包事件序列无效或已损坏')
      }
    }
    if (pkg.attachments !== undefined && !Array.isArray(pkg.attachments)) throw new UserError('会话包附件列表无效')
    return events
  }

  async function importDecodedPackage(pkg, workspace, fileName) {
    const events = validatePackage(pkg)
    const workspaceDir = ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
    await restoreAttachments(pkg.attachments)

    const newId = 'session-' + randomUUID()
    const originalHeader = pkg.session?.header ?? {}
    const createdAt = Number.isFinite(originalHeader.createdAt) ? originalHeader.createdAt : Date.now()
    const data = await ctx.sessionData.create(newId, { createdAt, cwd: workspaceDir, isSeeded: false }, { seed: events })
    // Persist the seed directly through SessionData: creating a live Session via
    // agents.createFromData would also append a session/end-seed marker that the
    // source log may not have, making later prefix merges from the original fail.
    try {
      await data.flush()
    } finally {
      await data.close()
    }
    await workspace.attachSession(newId)
    return {
      action: 'created',
      sessionId: newId,
      title: (typeof pkg.title === 'string' && pkg.title !== '' ? pkg.title : titleFromEvents(events)) || `未命名会话 ${shortId(newId)}`,
      workspaceTitle: workspace.title,
      eventCount: events.length,
      addedEvents: events.length,
      fileName,
    }
  }

  function rememberLineage(state, lineageId, sessionId) {
    if (typeof lineageId !== 'string' || lineageId === '') return
    state.lineages = state.lineages && typeof state.lineages === 'object' ? state.lineages : {}
    state.lineages[lineageId] = sessionId
  }

  function packageTitle(pkg, events) {
    return (typeof pkg.title === 'string' && pkg.title !== '' ? pkg.title : titleFromEvents(events)) || '未命名会话'
  }

  async function findExistingLocalSession(state, pkg, fileName) {
    const lineage = lineageOfPackage(pkg)
    const localIds = new Set((await ctx.sessionQuery.listSessions()).map(record => record.header.id))
    if (lineage) {
      const mapped = state.lineages?.[lineage]
      if (typeof mapped === 'string' && localIds.has(mapped)) return { sessionId: mapped, lineageId: lineage }
      if (localIds.has(lineage)) return { sessionId: lineage, lineageId: lineage }
    }
    // Packages imported before lineage ids existed: continue updating the copy recorded for this file.
    const prior = state.imported?.[fileName]?.localSessionId
    if (typeof prior === 'string' && localIds.has(prior)) return { sessionId: prior, lineageId: lineage || prior }
    return { sessionId: null, lineageId: lineage || null }
  }

  function mergeConflictError() {
    return new UserError('本地与云端的这条会话内容已分叉（两边都有新内容），无法自动合并；本地会话保持不变。可选择「另存为副本」导入为新会话。')
  }

  async function mergeIntoExistingSession(pkg, sessionId) {
    const remoteEvents = validatePackage(pkg)
    const snapshot = await ctx.sessionQuery.readSession(sessionId)
    if (!snapshot.session || snapshot.inheritedEventCount !== 0 || snapshot.session.parentSession || snapshot.session.origin || snapshot.session.isSeeded) {
      throw new UserError('本地对应的会话是分叉或子会话，无法合并更新；可选择「另存为副本」。')
    }
    const localEvents = snapshot.events
    const title = packageTitle(pkg, remoteEvents)
    let workspace = null
    try { workspace = ctx.workspaceRegistry.resolveBySession(sessionId) } catch { workspace = null }
    const base = {
      sessionId,
      title,
      workspaceTitle: workspace?.title ?? '',
      eventCount: localEvents.length,
      addedEvents: 0,
    }
    if (remoteEvents.length <= localEvents.length) {
      if (isEventPrefix(remoteEvents, localEvents)) {
        return { ...base, action: remoteEvents.length === localEvents.length ? 'up-to-date' : 'local-newer' }
      }
      throw mergeConflictError()
    }
    if (!isEventPrefix(localEvents, remoteEvents)) throw mergeConflictError()
    if (hasOpenTurn(localEvents)) {
      throw new UserError('本地原会话有未结束的轮次，请先在 DSH 中打开该会话让本轮正常结束，再导入更新；也可以选择「另存为副本」。')
    }
    if (ctx.agents.get(sessionId)) {
      throw new UserError('本地原会话正在 DSH 中使用，无法写入合并；请关闭该会话或重启 DSH 后再导入，也可以选择「另存为副本」。')
    }
    await restoreAttachments(pkg.attachments)
    const data = await ctx.sessionData.open(sessionId, { mode: 'write' })
    try {
      const currentCount = data.snapshotEvents().length
      if (currentCount !== localEvents.length) {
        throw new UserError('本地原会话在合并期间发生了变化，请稍后重试。')
      }
      data.append(remoteEvents.slice(localEvents.length))
      await data.flush()
    } finally {
      await data.close()
    }
    return { ...base, action: 'merged', eventCount: remoteEvents.length, addedEvents: remoteEvents.length - localEvents.length }
  }

  async function doImportFile(client, config, state, fileName, workspaceId, options = {}) {
    if (!FILE_NAME_RE.test(fileName)) throw new UserError('云端文件名无效')
    const buffer = await client.getPackage(fileName)
    if (!buffer) throw new UserError('云端会话包不存在或已被删除')
    const pkg = decodePackage(buffer, config.passphrase || undefined)
    const events = validatePackage(pkg)
    const lineageId = lineageOfPackage(pkg)
    let result
    if (options.copy === true) {
      const workspace = await resolveTargetWorkspace(workspaceId)
      result = await importDecodedPackage(pkg, workspace, fileName)
    } else {
      const existing = await findExistingLocalSession(state, pkg, fileName)
      if (existing.sessionId) {
        result = await mergeIntoExistingSession(pkg, existing.sessionId)
        if (existing.lineageId) rememberLineage(state, existing.lineageId, existing.sessionId)
      } else {
        const workspace = await resolveTargetWorkspace(workspaceId)
        result = await importDecodedPackage(pkg, workspace, fileName)
        rememberLineage(state, lineageId || result.sessionId, result.sessionId)
      }
    }
    result.fileName = fileName
    state.imported[fileName] = {
      sha256: sha256Hex(buffer),
      eventCount: result.eventCount,
      localSessionId: result.sessionId,
      importedAt: Date.now(),
      title: result.title,
      sourceDevice: pkg.source?.deviceName ?? '',
      originDeviceId: pkg.source?.deviceId ?? '',
    }
    if (result.action === 'created') {
      state.titleHints = state.titleHints && typeof state.titleHints === 'object' ? state.titleHints : {}
      const lastEventTime = Number(pkg.session.events[pkg.session.events.length - 1]?.time)
      state.titleHints[result.sessionId] = {
        title: result.title,
        updatedAt: Number.isFinite(lastEventTime) ? lastEventTime : Date.now(),
        importedFrom: pkg.source?.deviceName ?? '',
      }
    }
    return result
  }

  async function doUpload(sessionIds, config, state, client) {
    await client.ensureFolder()
    const results = []
    for (const sessionId of sessionIds) {
      try {
        if (typeof sessionId !== 'string' || sessionId === '') throw new UserError('会话 ID 无效')
        const pkg = await buildPackage(sessionId, config, state)
        const buffer = encodePackage(pkg, config.passphrase || undefined)
        if (buffer.length > MAX_PACKAGE_BYTES) throw new UserError('会话包超过 200MB，暂不支持上传')
        const fileName = fileStem(sessionId)
        await client.putPackage(fileName, buffer)
        const hash = sha256Hex(buffer)
        const summary = summarizePackage(pkg, buffer)
        state.shared[sessionId] = {
          fileName,
          sha256: hash,
          eventCount: pkg.session.events.length,
          uploadedAt: Date.now(),
          title: pkg.title,
        }
        state.lineages = state.lineages && typeof state.lineages === 'object' ? state.lineages : {}
        if (!state.lineages[pkg.lineageId]) state.lineages[pkg.lineageId] = sessionId
        state.remoteCache[fileName] = {
          fileName,
          lastModified: '',
          size: buffer.length,
          sha256: hash,
          ...summary,
        }
        results.push({ sessionId, ok: true, fileName, title: pkg.title, bytes: buffer.length, eventCount: pkg.session.events.length, attachmentCount: pkg.attachments.length })
        log('已上传会话包', fileName, pkg.title)
      } catch (error) {
        results.push({ sessionId, ok: false, error: errorText(error) })
      }
    }
    return results
  }

  async function runAutoPull() {
    const report = { at: Date.now(), imported: [], errors: [], skipped: 0 }
    try {
      const config = await loadConfig()
      if (config.autoPull === false || !config.url || !config.username || !config.password) return
      const client = makeClient(config)
      const state = readState()
      await doScanRemote(client, config, state)
      const entries = Object.values(state.remoteCache)
        .filter(entry => !entry.error && entry.originDeviceId && entry.originDeviceId !== state.deviceId)
        .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
      for (const entry of entries) {
        const prior = state.imported[entry.fileName]
        if (prior && prior.sha256 && entry.sha256 && prior.sha256 === entry.sha256) { report.skipped += 1; continue }
        try {
          const result = await doImportFile(client, config, state, entry.fileName, undefined)
          report.imported.push({ fileName: entry.fileName, title: result.title, sessionId: result.sessionId, workspaceTitle: result.workspaceTitle, action: result.action })
          log('启动同步已处理', entry.fileName, result.action, result.title)
        } catch (error) {
          report.errors.push({ fileName: entry.fileName, error: errorText(error) })
        }
      }
      state.lastAutoPull = report
      writeState(state)
    } catch (error) {
      report.errors.push({ fileName: '', error: errorText(error) })
      try {
        const state = readState()
        state.lastAutoPull = report
        writeState(state)
      } catch { /* ignore */ }
    }
  }

  function parseConfigInput(body) {
    const patch = {}
    if (typeof body.url === 'string') patch.url = body.url.trim()
    if (typeof body.username === 'string') patch.username = body.username.trim()
    if (typeof body.folder === 'string') patch.folder = body.folder.trim()
    if (typeof body.deviceName === 'string') patch.deviceName = body.deviceName.trim()
    if (typeof body.autoPull === 'boolean') patch.autoPull = body.autoPull
    if (typeof body.password === 'string' && body.password !== '') patch.password = body.password
    if (body.clearPassword === true) patch.password = ''
    if (typeof body.passphrase === 'string' && body.passphrase !== '') patch.passphrase = body.passphrase
    if (body.clearPassphrase === true) patch.passphrase = ''
    return patch
  }

  async function readJsonBody(req) {
    return await new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', chunk => {
        size += chunk.length
        if (size > 1024 * 1024) {
          reject(new UserError('请求体过大'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (chunks.length === 0) { resolve({}); return }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          resolve(parsed && typeof parsed === 'object' ? parsed : {})
        } catch {
          reject(new UserError('请求体不是合法 JSON'))
        }
      })
      req.on('error', reject)
    })
  }

  function sendJson(res, status, body) {
    const text = JSON.stringify(body)
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Length', Buffer.byteLength(text))
    res.end(text)
  }

  async function handleApi(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname !== API_BASE && !url.pathname.startsWith(API_BASE + '/')) {
        sendJson(res, 404, { ok: false, error: 'not found' })
        return
      }
      const endpoint = url.pathname.slice(API_BASE.length).replace(/^\/+|\/+$/g, '')
      const method = req.method ?? 'GET'

      if (endpoint === 'state' && (method === 'GET' || method === 'HEAD')) {
        sendJson(res, 200, { ok: true, state: await buildUiState() })
        return
      }

      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }

      const body = await readJsonBody(req)

      if (endpoint === 'test') {
        const patch = parseConfigInput(body)
        const previous = await loadConfig()
        const candidate = { ...previous, ...patch }
        if (candidate.deviceName === '') candidate.deviceName = os.hostname()
        if (!candidate.url) throw new UserError('请填写 WebDAV 地址')
        if (!candidate.username) throw new UserError('请填写坚果云账号（邮箱）')
        if (!candidate.password) throw new UserError('请填写坚果云应用密码')
        if (typeof candidate.folder !== 'string' || candidate.folder.trim() === '') throw new UserError('请填写云端文件夹（不要直接使用 WebDAV 根目录）')
        let client
        try { client = new WebDavClient({ baseUrl: candidate.url, username: candidate.username, password: candidate.password, folder: candidate.folder }) }
        catch (error) { throw new UserError(errorText(error)) }
        await client.ensureFolder()
        const files = await client.listPackageFiles()
        sendJson(res, 200, { ok: true, count: files.length })
        return
      }

      if (endpoint === 'reset') {
        await exclusive(async () => {
          await ctx.credentials.deleteRecord(CRED_KEY)
          const state = readState()
          state.remoteCache = {}
          state.lastScanAt = null
          state.lastAutoPull = null
          writeState(state)
        })
        sendJson(res, 200, { ok: true, state: await buildUiState() })
        return
      }

      if (endpoint === 'config') {
        const patch = parseConfigInput(body)
        const previous = await loadConfig()
        const next = { ...previous, ...patch }
        if (next.deviceName === '') next.deviceName = os.hostname()
        if (!next.url) throw new UserError('请填写 WebDAV 地址')
        if (typeof next.folder !== 'string' || next.folder.trim() === '') throw new UserError('请填写云端文件夹（不要直接使用 WebDAV 根目录）')
        try { new WebDavClient({ baseUrl: next.url, username: next.username, password: next.password || 'x', folder: next.folder }) }
        catch (error) { throw new UserError(errorText(error)) }
        if (!next.username) throw new UserError('请填写坚果云账号（邮箱）')
        if (!next.password) throw new UserError('请填写坚果云应用密码')
        await saveConfig({ url: next.url, username: next.username, folder: next.folder, deviceName: next.deviceName, autoPull: next.autoPull !== false, password: next.password, passphrase: next.passphrase || '' })
        if (previous.url !== next.url || previous.username !== next.username || previous.folder !== next.folder || (previous.passphrase || '') !== (next.passphrase || '') || (previous.password || '') !== (next.password || '')) {
          await exclusive(async () => {
            const state = readState()
            state.remoteCache = {}
            state.lastScanAt = null
            writeState(state)
          })
        }
        sendJson(res, 200, { ok: true, state: await buildUiState() })
        return
      }

      if (endpoint === 'refresh') {
        const state = await exclusive(async () => {
          const config = await loadConfig()
          const client = makeClient(config)
          const current = readState()
          await doScanRemote(client, config, current)
          writeState(current)
          return current
        })
        const config = await loadConfig()
        const sessions = await listLocalSessions(state)
        sendJson(res, 200, {
          ok: true,
          state: {
            config: publicConfig(config),
            sessions,
            workspaces: ctx.workspaceRegistry.list().map(workspace => ({ id: workspace.id, title: workspace.title })),
            remote: remoteList(state),
            lastScanAt: state.lastScanAt ?? null,
            lastAutoPull: state.lastAutoPull ?? null,
          },
        })
        return
      }

      if (endpoint === 'upload') {
        const sessionIds = Array.isArray(body.sessionIds) ? body.sessionIds.filter(id => typeof id === 'string' && id !== '') : []
        if (sessionIds.length === 0) throw new UserError('请先选择要分享的会话')
        let results = []
        await exclusive(async () => {
          const config = await loadConfig()
          const client = makeClient(config)
          const state = readState()
          results = await doUpload(sessionIds, config, state, client)
          writeState(state)
        })
        sendJson(res, 200, { ok: true, results, state: await buildUiState() })
        return
      }

      if (endpoint === 'import') {
        const fileName = String(body.fileName ?? '')
        const workspaceId = typeof body.workspaceId === 'string' && body.workspaceId !== '' ? body.workspaceId : undefined
        const copy = body.copy === true
        let result
        await exclusive(async () => {
          const config = await loadConfig()
          const client = makeClient(config)
          const state = readState()
          result = await doImportFile(client, config, state, fileName, workspaceId, { copy })
          writeState(state)
        })
        sendJson(res, 200, { ok: true, result, state: await buildUiState() })
        return
      }

      if (endpoint === 'delete') {
        const fileName = String(body.fileName ?? '')
        if (!FILE_NAME_RE.test(fileName)) throw new UserError('云端文件名无效')
        await exclusive(async () => {
          const config = await loadConfig()
          const client = makeClient(config)
          const state = readState()
          const owned = Object.entries(state.shared).filter(([, entry]) => entry.fileName === fileName)
          if (owned.length === 0) throw new UserError('只能取消本机分享的云端会话包')
          await client.deletePackage(fileName)
          for (const [sessionId] of owned) delete state.shared[sessionId]
          delete state.remoteCache[fileName]
          delete state.imported[fileName]
          writeState(state)
        })
        sendJson(res, 200, { ok: true, state: await buildUiState() })
        return
      }

      sendJson(res, 404, { ok: false, error: '未知操作' })
    } catch (error) {
      const status = error instanceof UserError ? 400 : (error instanceof WebDavError ? (error.status === 0 ? 502 : 400) : 500)
      if (status === 500) log('API 处理失败:', errorText(error))
      try { sendJson(res, status, { ok: false, error: errorText(error) }) } catch { /* response may already be gone */ }
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_BASE,
    auth: 'required',
    handler: handleApi,
  }), 'dsh-cloud-sync: api route')

  ctx.effect(() => {
    const timer = setTimeout(() => {
      exclusive(runAutoPull).catch(error => log('启动同步失败:', errorText(error)))
    }, 4000)
    return () => clearTimeout(timer)
  }, 'dsh-cloud-sync: startup pull')
}
