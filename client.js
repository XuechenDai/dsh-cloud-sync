/**
 * DSH cloud session sync — browser half.
 *
 * Adds:
 *  - a cloud button in the sidebar workspace header (opens the manager dialog)
 *  - a cloud button on each sidebar session row (opens the dialog with that session selected)
 *  - the manager dialog in shell.overlay: WebDAV settings, local session checkboxes,
 *    upload, remote list, import into a chosen workspace, and cancel-share.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-cloud-sync',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useSyncExternalStore } = React

    const NS = 'dsh-cloud-sync'
    const API_PATH = 'api/local/dsh-cloud-sync/'
    const zh = {
      openLabel: '云端会话：分享与导入',
      shareSession: '分享到云端',
      title: '云端会话共享',
      subtitle: '通过坚果云 WebDAV 在电脑之间同步选定的会话',
      close: '关闭',
      loading: '正在加载…',
      configTitle: '连接设置（坚果云 WebDAV）',
      urlLabel: 'WebDAV 地址',
      usernameLabel: '账号（坚果云邮箱）',
      passwordLabel: '应用密码',
      passwordPlaceholder: '已保存，留空表示不修改',
      passphraseLabel: '加密口令（可选）',
      passphrasePlaceholder: '已设置，留空表示不修改',
      passphraseHint: '设置后云端会话包会加密；另一台电脑需要填写相同口令。',
      passphraseStateSet: '加密口令已设置；留空保持不变。',
      passphraseStateUnset: '未设置加密口令：上传的会话包不会加密。',
      passwordHint: '应用密码在坚果云「账户信息 → 安全选项 → 第三方应用管理」中生成，不是登录密码。',
      folderLabel: '云端文件夹',
      deviceLabel: '设备名称',
      autoPullLabel: '启动 DSH 时自动同步其他电脑的分享（合并到原会话，或新建会话）',
      autoPullNote: '仅在 DSH 启动约 4 秒后扫描一次；同一会话的新内容会合并到本地原会话，本地没有对应会话时才新建到「云端共享」工作区。不会导入本机上传的分享；两端同时有新内容时不会自动合并，只保留本地并在上次同步结果中记为失败。修改后需保存，下次启动生效。',
      saveTest: '测试连接并保存',
      clearPassphrase: '清除口令',
      clearPassphraseConfirm: '清除后，新上传的会话包将不再加密，云端已有的加密包仍需口令才能读取。继续吗？',
      clearSavedConfig: '清除已保存的连接信息',
      clearSavedConfigConfirm: '确定清除本机保存的云端连接信息吗？云端文件不会被删除，但本机将无法继续同步，直到重新填写。',
      configCleared: '已清除本机保存的连接信息',
      passphraseCleared: '已清除加密口令',
      discardConfirm: '连接设置有未保存的修改，确定放弃并关闭吗？',
      busyConfig: '正在测试连接并保存…',
      busyRefresh: '正在读取云端…',
      busyUpload: '正在上传…',
      busyImport: '正在导入…',
      busyDelete: '正在取消分享…',
      localTitle: '本机会话',
      searchPlaceholder: '搜索标题或工作区',
      selectAll: '全选',
      selectFiltered: '全选筛选结果',
      clear: '清空',
      upload: '分享所选到云端',
      updateUpload: '更新云端分享',
      noLocal: '没有可分享的会话',
      selectedPrefix: '已选',
      shared: '已分享',
      importedFromBadge: '云端副本 · 来自',
      events: '条事件',
      attachments: '个附件',
      lastUpload: '上次上传',
      remoteTitle: '云端分享',
      refresh: '刷新云端',
      targetWorkspace: '导入到工作区',
      cloudWorkspaceAuto: '云端共享（自动创建）',
      importBtn: '导入到本机',
      importUpdate: '合并到本地原会话',
      saveCopy: '另存为副本',
      mergeHint: '已存在的会话会合并到本地原对话（目标工作区只用于本地没有的新会话）；只有本地没有对应会话时，才新建到所选工作区。',
      mergedNotice: '已合并到原会话：',
      upToDateNotice: '本地原会话已是最新，无需导入',
      localNewerNotice: '本地原会话比云端更新，已保留本地版本',
      imported: '已导入',
      update: '有更新',
      own: '本机分享',
      new: '可导入',
      readingError: '读取失败',
      deleteOwn: '取消分享',
      deleteConfirmTitle: '从云端删除这个会话包？',
      deleteConfirmHint: '其他电脑将无法再导入；已有本地副本不受影响，且不可撤销。',
      keep: '保留',
      confirmDeleteCloud: '确认删除云端文件',
      nothingRemote: '云端还没有共享会话',
      remoteEmptyHint: '已有其他电脑的分享？保存连接后点“刷新云端”再导入。',
      remoteLoading: '正在读取云端分享…',
      remoteError: '无法读取云端分享',
      retry: '重试',
      lastAutoPull: '上次启动同步：处理',
      lastAutoPullErrors: '失败',
      lastAutoPullSkipped: '跳过已导入',
      lastAutoPullNone: '尚未执行过启动拉取',
      batchConfirmPrefix: '即将分享所选会话，共',
      batchConfirmSuffix: '个。确认继续吗？',
      overwriteConfirmPrefix: '所选会话中有',
      overwriteConfirmSuffix: '个已分享，继续会覆盖云端旧版本（云端不保留历史）。确认继续吗？',
      securityHint: '会话包包含对话记录、工具输出和已引用的附件，不含账号凭据。',
      configSaved: '连接成功，云端分享数：',
      refreshed: '已刷新，云端分享数：',
      uploadedOk: '已上传会话数：',
      uploadedPartial: '部分上传失败',
      importedNotice: '已导入为新会话：',
      deletedNotice: '已取消分享并删除云端文件',
      savedRefreshFailed: '已保存，但读取云端失败：',
      unsupportedPreselect: '这个会话暂不支持分享（分叉、子代理或含子代理的会话）。',
      busyPrefix: '处理中：',
    }
    const en = {
      openLabel: 'Cloud sessions: share and import',
      shareSession: 'Share to cloud',
      title: 'Cloud session sharing',
      subtitle: 'Sync selected sessions between computers through a Nutstore WebDAV folder',
      close: 'Close',
      loading: 'Loading…',
      configTitle: 'Connection (Nutstore WebDAV)',
      urlLabel: 'WebDAV URL',
      usernameLabel: 'Account (Nutstore email)',
      passwordLabel: 'App password',
      passwordPlaceholder: 'Saved; leave blank to keep',
      passphraseLabel: 'Encryption passphrase (optional)',
      passphrasePlaceholder: 'Set; leave blank to keep',
      passphraseHint: 'When set, cloud packages are encrypted and other computers need the same passphrase.',
      passphraseStateSet: 'Encryption passphrase is set; leave blank to keep it.',
      passphraseStateUnset: 'No encryption passphrase: uploaded packages are not encrypted.',
      passwordHint: 'Create the app password in Nutstore under Account → Security options → Third-party apps. It is not your login password.',
      folderLabel: 'Cloud folder',
      deviceLabel: 'Device name',
      autoPullLabel: 'Sync shares from other computers when DSH starts (merge into existing sessions or create new ones)',
      autoPullNote: 'Scans once about 4 seconds after DSH starts. New content in a session is merged into the local original; only sessions missing locally are created in the Cloud shares workspace. This computer’s own shares are skipped. If both sides added new content, nothing is merged automatically: the local session is kept and the failure is recorded in the last sync result. Save changes; they apply at the next start.',
      saveTest: 'Test connection and save',
      clearPassphrase: 'Clear passphrase',
      clearPassphraseConfirm: 'After clearing, newly uploaded packages will be unencrypted; existing encrypted packages still need the passphrase. Continue?',
      clearSavedConfig: 'Clear saved connection',
      clearSavedConfigConfirm: 'Clear the cloud connection saved on this computer? Cloud files are kept, but syncing stops until configured again.',
      configCleared: 'Saved connection cleared',
      passphraseCleared: 'Encryption passphrase cleared',
      discardConfirm: 'Connection settings have unsaved changes. Discard and close?',
      busyConfig: 'Testing the connection and saving…',
      busyRefresh: 'Reading the cloud…',
      busyUpload: 'Uploading…',
      busyImport: 'Importing…',
      busyDelete: 'Removing share…',
      localTitle: 'Local sessions',
      searchPlaceholder: 'Search title or workspace',
      selectAll: 'Select all',
      selectFiltered: 'Select filtered',
      clear: 'Clear',
      upload: 'Share selected to cloud',
      updateUpload: 'Update cloud shares',
      noLocal: 'No shareable sessions',
      selectedPrefix: 'selected',
      shared: 'Shared',
      importedFromBadge: 'Cloud copy · from',
      events: 'events',
      attachments: 'attachments',
      lastUpload: 'last upload',
      remoteTitle: 'Cloud shares',
      refresh: 'Refresh cloud',
      targetWorkspace: 'Import into workspace',
      cloudWorkspaceAuto: 'Cloud shares (created automatically)',
      importBtn: 'Import locally',
      importUpdate: 'Merge into local original',
      saveCopy: 'Save as a copy',
      mergeHint: 'Existing sessions are merged into the local original (the target workspace only applies to sessions missing locally). A new session is created in the selected workspace only when no local original exists.',
      mergedNotice: 'Merged into the existing session: ',
      upToDateNotice: 'The local original is already up to date',
      localNewerNotice: 'The local original is newer than the cloud; local version kept',
      imported: 'Imported',
      update: 'Update available',
      own: 'This computer',
      new: 'Available',
      readingError: 'Read failed',
      deleteOwn: 'Unshare',
      deleteConfirmTitle: 'Delete this session package from the cloud?',
      deleteConfirmHint: 'Other computers will no longer be able to import it. Existing local copies are unaffected. This cannot be undone.',
      keep: 'Keep',
      confirmDeleteCloud: 'Delete cloud file',
      nothingRemote: 'No shared sessions in the cloud yet',
      remoteEmptyHint: 'Is there a share from another computer? Save the connection, then select Refresh cloud and import.',
      remoteLoading: 'Reading cloud shares…',
      remoteError: 'Could not read cloud shares',
      retry: 'Retry',
      lastAutoPull: 'Last startup sync: processed',
      lastAutoPullErrors: 'failed',
      lastAutoPullSkipped: 'skipped already imported',
      lastAutoPullNone: 'Startup pull has not run yet',
      batchConfirmPrefix: 'Share',
      batchConfirmSuffix: 'selected sessions to the cloud?',
      overwriteConfirmPrefix: 'Of the selected sessions,',
      overwriteConfirmSuffix: 'already exist in the cloud and will be overwritten (no cloud history). Continue?',
      securityHint: 'Packages contain conversation transcripts, tool output, and referenced attachments. Account credentials are never included.',
      configSaved: 'Connected. Cloud shares: ',
      refreshed: 'Refreshed. Cloud shares: ',
      uploadedOk: 'Uploaded sessions: ',
      uploadedPartial: 'Some uploads failed',
      importedNotice: 'Imported as a new session: ',
      deletedNotice: 'Share removed from the cloud',
      savedRefreshFailed: 'Saved, but reading the cloud failed: ',
      unsupportedPreselect: 'This session cannot be shared (forks, subagents, sessions with subagents, or inherited prefixes are not supported).',
      busyPrefix: 'Working:',
    }

    const CSS = `
.dshcs-backdrop{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.42);}
.dshcs-dialog{width:min(880px,96vw);max-height:92vh;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.32);font-family:inherit;font-size:13px;line-height:1.5;outline:none;}
.dshcs-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:16px 20px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);}
.dshcs-title{font-size:16px;font-weight:600;outline:none;}
.dshcs-sub{color:var(--dsw-alias-label-secondary);font-size:12px;margin-top:2px;}
.dshcs-body{padding:14px 20px 18px;overflow:auto;display:flex;flex-direction:column;gap:16px;}
.dshcs-section{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1);}
.dshcs-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;}
.dshcs-section-title{font-weight:600;font-size:13px;}
.dshcs-muted{color:var(--dsw-alias-label-secondary);font-size:12px;}
.dshcs-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px;}
@media (max-width:640px){.dshcs-grid{grid-template-columns:minmax(0,1fr);}}
.dshcs-field{display:flex;flex-direction:column;gap:4px;min-width:0;}
.dshcs-label{font-size:12px;color:var(--dsw-alias-label-secondary);}
.dshcs-input{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;outline:none;}
.dshcs-input:focus,.dshcs-input:focus-visible{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 28%,transparent);}
.dshcs-input:disabled{opacity:.6;}
.dshcs-check{display:flex;align-items:flex-start;gap:6px;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;}
.dshcs-check input{margin-top:2px;flex:none;}
.dshcs-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;}
.dshcs-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:5px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;}
.dshcs-btn:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent);}
.dshcs-btn:disabled{opacity:.5;cursor:default;}
.dshcs-btn:focus-visible,.dshcs-iconbtn:focus-visible,.dshcs-rowbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
.dshcs-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent);}
.dshcs-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);}
.dshcs-btn-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);}
.dshcs-btn-ghost{border-color:transparent;padding:4px 7px;font-size:14px;}
.dshcs-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:inherit;cursor:pointer;flex:none;}
.dshcs-iconbtn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent);}
.dshcs-rowbtn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;flex:none;}
.dshcs-rowbtn:hover{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);}
.dshcs-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 8px;}
.dshcs-toolbar .dshcs-input{max-width:220px;font-size:12px;padding:5px 8px;}
.dshcs-list{max-height:240px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);}
.dshcs-row{display:flex;align-items:flex-start;gap:9px;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);cursor:pointer;}
.dshcs-row:last-child{border-bottom:0;}
.dshcs-row:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 4%,transparent);}
.dshcs-row input{margin-top:3px;flex:none;}
.dshcs-row-main{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px;}
.dshcs-row-title{font-size:13px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dshcs-row-meta{font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;gap:8px;flex-wrap:wrap;align-items:center;}
.dshcs-remote-block{border-bottom:1px solid var(--dsw-alias-border-l1);}
.dshcs-remote-block:last-child{border-bottom:0;}
.dshcs-remote-row{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:9px 10px;}
.dshcs-remote-actions{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;flex:none;}
.dshcs-delete-confirm{padding:10px 12px;margin:0 10px 10px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,transparent);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 6%,transparent);display:flex;flex-direction:column;gap:6px;}
.dshcs-delete-title{font-size:12px;font-weight:600;color:var(--dsw-alias-state-error-primary);}
.dshcs-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:11px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);}
.dshcs-badge-new{color:var(--dsw-alias-brand-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);}
.dshcs-badge-ok{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);}
.dshcs-badge-warn{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent);}
.dshcs-badge-own{color:var(--dsw-alias-brand-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,transparent);}
.dshcs-badge-error{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);}
.dshcs-notice{padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);font-size:12px;white-space:pre-wrap;word-break:break-word;}
.dshcs-notice-success{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 40%,transparent);}
.dshcs-notice-error{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,transparent);}
.dshcs-notice-info{color:var(--dsw-alias-label-primary);}
.dshcs-busy{font-size:12px;color:var(--dsw-alias-state-warn-primary);}
.dshcs-empty{padding:12px;color:var(--dsw-alias-label-secondary);font-size:12px;text-align:center;}
.dshcs-empty-error{color:var(--dsw-alias-state-error-primary);}
.dshcs-error-row{padding:8px 10px;font-size:12px;color:var(--dsw-alias-state-error-primary);border-bottom:1px solid var(--dsw-alias-border-l1);}
.dshcs-footer{font-size:11px;color:var(--dsw-alias-label-secondary);padding:0 2px;}
`

    // ---- module-scoped dialog state -------------------------------------------------
    let modal = { open: false, preselect: null, token: 0 }
    const listeners = new Set()
    function emit() { for (const listener of [...listeners]) listener() }
    function openCloudSync(sessionId) {
      modal = { open: true, preselect: sessionId ?? null, token: modal.token + 1 }
      emit()
    }
    function closeCloudSync() {
      modal = { open: false, preselect: null, token: modal.token }
      emit()
    }
    function subscribeModal(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
    function modalSnapshot() { return modal }

    function errText(error) { return error instanceof Error ? error.message : String(error) }

    async function api(endpoint, body) {
      const post = body !== undefined
      let response
      try {
        response = await fetch(API_PATH + endpoint, {
          method: post ? 'POST' : 'GET',
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            ...(post ? { 'Content-Type': 'application/json' } : {}),
          },
          body: post ? JSON.stringify(body) : undefined,
        })
      } catch (error) {
        throw new Error('无法连接本机 DSH 服务：' + errText(error))
      }
      const text = await response.text()
      let data
      try { data = JSON.parse(text) } catch { throw new Error('服务端返回了非 JSON 响应（HTTP ' + response.status + '）') }
      if (!response.ok || data?.ok === false) throw new Error(data?.error || ('请求失败（HTTP ' + response.status + '）'))
      return data
    }

    function formFrom(config) {
      return {
        url: config.url || '',
        username: config.username || '',
        password: '',
        folder: config.folder || 'DSH云端共享',
        deviceName: config.deviceName || '',
        passphrase: '',
        autoPull: config.autoPull !== false,
      }
    }

    function fmtNumber(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '0'
      return number.toLocaleString()
    }
    function fmtBytes(value) {
      const number = Number(value)
      if (!Number.isFinite(number) || number <= 0) return '0 B'
      if (number < 1024) return number + ' B'
      if (number < 1024 * 1024) return (number / 1024).toFixed(1) + ' KB'
      return (number / 1024 / 1024).toFixed(1) + ' MB'
    }
    function fmtTime(ms) {
      const number = Number(ms)
      if (!Number.isFinite(number) || number <= 0) return ''
      try { return new Date(number).toLocaleString() } catch { return '' }
    }
    function badgeClass(status) {
      if (status === 'new') return 'dshcs-badge dshcs-badge-new'
      if (status === 'imported') return 'dshcs-badge dshcs-badge-ok'
      if (status === 'update') return 'dshcs-badge dshcs-badge-warn'
      if (status === 'own') return 'dshcs-badge dshcs-badge-own'
      return 'dshcs-badge dshcs-badge-error'
    }
    function statusLabel(t, status) {
      if (status === 'new') return t('new')
      if (status === 'imported') return t('imported')
      if (status === 'update') return t('update')
      if (status === 'own') return t('own')
      return t('readingError')
    }

    // ---- icons ---------------------------------------------------------------------
    function CloudGlyph({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
        h('path', { d: 'M7 18h10a4 4 0 0 0 .8-7.92A6 6 0 0 0 6.1 9.4 4.3 4.3 0 0 0 7 18Z' }),
        h('path', { d: 'M12 16V11' }),
        h('path', { d: 'm9.5 13.5 2.5-2.5 2.5 2.5' }),
      )
    }

    function CloudSidebarButton(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const label = t('openLabel')
      return h('button', {
        type: 'button', className: 'dshcs-iconbtn', title: label, 'aria-label': label,
        onClick: () => openCloudSync(),
      }, h(CloudGlyph, { size: 16 }))
    }

    function CloudRowButton(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const label = t('shareSession')
      return h('button', {
        type: 'button', className: 'dshcs-rowbtn',
        title: label + (props.displayTitle ? '：' + props.displayTitle : ''),
        'aria-label': label,
        onClick: () => openCloudSync(props.sessionId),
      }, h(CloudGlyph, { size: 14 }))
    }

    // ---- manager dialog ------------------------------------------------------------
    function CloudSyncDialog(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const [data, setData] = useState(null)
      const [form, setForm] = useState(null)
      const [selected, setSelected] = useState(() => new Set(props.preselect ? [props.preselect] : []))
      const [search, setSearch] = useState('')
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [workspaceId, setWorkspaceId] = useState('')
      const [pendingDelete, setPendingDelete] = useState(null)
      const [dirty, setDirty] = useState(false)
      const [remoteError, setRemoteError] = useState(null)
      const alive = useRef(true)
      const dialogRef = useRef(null)

      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      useEffect(() => {
        if (!props.preselect) return
        setSelected(prev => {
          if (prev.has(props.preselect)) return prev
          const next = new Set(prev)
          next.add(props.preselect)
          return next
        })
      }, [props.preselect, props.token])

      // Initial load: state, then a background cloud refresh. Escape handling is in its own effect below.
      useEffect(() => {
        let cancelled = false
        ;(async () => {
          try {
            const res = await api('state')
            if (cancelled) return
            setData(res.state)
            setForm(formFrom(res.state.config))
            setDirty(false)
            const cfg = res.state.config
            if (cfg.hasPassword && cfg.url && cfg.username) {
              setBusy('refresh')
              setRemoteError(null)
              try {
                const refreshed = await api('refresh', {})
                if (!cancelled) setData(refreshed.state)
              } catch (error) {
                if (!cancelled) {
                  setRemoteError(errText(error))
                  setNotice({ kind: 'error', text: errText(error) })
                }
              } finally {
                if (!cancelled) setBusy('')
              }
            }
          } catch (error) {
            if (!cancelled) setNotice({ kind: 'error', text: errText(error) })
          }
        })()
        return () => { cancelled = true }
      }, [])

      // Drop selections that are not shareable sessions in the latest state.
      useEffect(() => {
        if (!data) return
        const valid = new Set((data.sessions ?? []).map(session => session.id))
        setSelected(prev => {
          const next = new Set([...prev].filter(id => valid.has(id)))
          return next.size === prev.size ? prev : next
        })
        if (props.preselect && !valid.has(props.preselect)) {
          setNotice({ kind: 'error', text: t('unsupportedPreselect') })
        }
      }, [data, props.preselect])

      // Escape: do not close while a task is running or composition is in progress.
      useEffect(() => {
        const onKey = event => {
          if (event.key !== 'Escape' || event.isComposing) return
          if (busy) return
          if (dirty && !window.confirm(t('discardConfirm'))) return
          closeCloudSync()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [busy, dirty, t])

      // Focus the dialog on open, restore focus to the opener on close.
      useEffect(() => {
        const previous = document.activeElement
        const dialog = dialogRef.current
        if (dialog) dialog.focus()
        return () => {
          try { if (previous && typeof previous.focus === 'function') previous.focus() } catch { /* ignore */ }
        }
      }, [])

      function attemptClose() {
        if (busy) return
        if (dirty && !window.confirm(t('discardConfirm'))) return
        closeCloudSync()
      }

      function updateForm(key, value) {
        setDirty(true)
        setForm(prev => ({ ...(prev || {}), [key]: value }))
      }

      function buildConfigPayload(includeSecrets) {
        const payload = {
          url: form.url, username: form.username, folder: form.folder,
          deviceName: form.deviceName, autoPull: !!form.autoPull,
        }
        if (includeSecrets) {
          if (form.password) payload.password = form.password
          if (form.passphrase) payload.passphrase = form.passphrase
        }
        return payload
      }

      async function saveConfig(event) {
        if (event && event.preventDefault) event.preventDefault()
        if (busy || !form) return
        setBusy('config')
        setNotice(null)
        setRemoteError(null)
        try {
          const payload = buildConfigPayload(true)
          // Test before saving so a wrong password/address never replaces a working configuration.
          await api('test', payload)
          const saved = await api('config', payload)
          if (!alive.current) return
          setData(saved.state)
          setForm(formFrom(saved.state.config))
          setDirty(false)
          try {
            const refreshed = await api('refresh', {})
            if (!alive.current) return
            setData(refreshed.state)
            setNotice({ kind: 'success', text: t('configSaved') + refreshed.state.remote.length })
          } catch (refreshError) {
            if (!alive.current) return
            setRemoteError(errText(refreshError))
            setNotice({ kind: 'error', text: t('savedRefreshFailed') + errText(refreshError) })
          }
        } catch (error) {
          if (alive.current) setNotice({ kind: 'error', text: errText(error) })
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function refreshCloud() {
        if (busy) return
        setPendingDelete(null)
        setBusy('refresh')
        setNotice(null)
        setRemoteError(null)
        try {
          const res = await api('refresh', {})
          if (!alive.current) return
          setData(res.state)
          setNotice({ kind: 'success', text: t('refreshed') + res.state.remote.length })
        } catch (error) {
          if (alive.current) {
            setRemoteError(errText(error))
            setNotice({ kind: 'error', text: errText(error) })
          }
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function clearPassphrase() {
        if (busy || !form) return
        if (!window.confirm(t('clearPassphraseConfirm'))) return
        setBusy('config')
        setNotice(null)
        setRemoteError(null)
        try {
          const payload = { ...buildConfigPayload(false), clearPassphrase: true }
          const saved = await api('config', payload)
          if (!alive.current) return
          setData(saved.state)
          setForm(formFrom(saved.state.config))
          setDirty(false)
          try {
            const refreshed = await api('refresh', {})
            if (!alive.current) return
            setData(refreshed.state)
          } catch (refreshError) {
            if (alive.current) setRemoteError(errText(refreshError))
          }
          if (alive.current) setNotice({ kind: 'success', text: t('passphraseCleared') })
        } catch (error) {
          if (alive.current) setNotice({ kind: 'error', text: errText(error) })
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function resetConfig() {
        if (busy || !data?.config?.hasPassword) return
        if (!window.confirm(t('clearSavedConfigConfirm'))) return
        setBusy('config')
        setNotice(null)
        setRemoteError(null)
        try {
          const res = await api('reset', {})
          if (!alive.current) return
          setData(res.state)
          setForm(formFrom(res.state.config))
          setDirty(false)
          setPendingDelete(null)
          setNotice({ kind: 'success', text: t('configCleared') })
        } catch (error) {
          if (alive.current) setNotice({ kind: 'error', text: errText(error) })
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function uploadSelected() {
        if (busy || !data) return
        const ids = [...selected].filter(id => Array.isArray(data.sessions) && data.sessions.some(session => session.id === id))
        if (ids.length === 0) return
        const selectedShared = (data.sessions ?? []).filter(session => ids.includes(session.id) && session.shared).length
        if (selectedShared > 0 && !window.confirm(t('overwriteConfirmPrefix') + ' ' + selectedShared + ' ' + t('overwriteConfirmSuffix'))) return
        if (ids.length > 10 && !window.confirm(t('batchConfirmPrefix') + ' ' + ids.length + ' ' + t('batchConfirmSuffix'))) return
        setPendingDelete(null)
        setBusy('upload')
        setNotice(null)
        try {
          const res = await api('upload', { sessionIds: ids })
          if (!alive.current) return
          setData(res.state)
          const ok = res.results.filter(item => item.ok).length
          const failed = res.results.filter(item => !item.ok)
          if (failed.length === 0) {
            setSelected(new Set())
            setNotice({ kind: 'success', text: t('uploadedOk') + ok })
          } else {
            setSelected(new Set(failed.map(item => item.sessionId)))
            setNotice({ kind: 'error', text: t('uploadedOk') + ok + '；' + t('uploadedPartial') + '：' + failed.map(item => errText(item.error)).slice(0, 3).join('；') })
          }
        } catch (error) {
          if (alive.current) setNotice({ kind: 'error', text: errText(error) })
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function importRemote(fileName, copy) {
        if (busy) return
        setPendingDelete(null)
        setBusy('import')
        setNotice(null)
        try {
          const res = await api('import', { fileName, workspaceId: workspaceId || undefined, copy: copy === true })
          if (!alive.current) return
          setData(res.state)
          const result = res.result
          if (result.action === 'merged') {
            setNotice({ kind: 'success', text: t('mergedNotice') + result.title + '（+' + result.addedEvents + '）' })
          } else if (result.action === 'up-to-date') {
            setNotice({ kind: 'success', text: t('upToDateNotice') })
          } else if (result.action === 'local-newer') {
            setNotice({ kind: 'success', text: t('localNewerNotice') })
          } else {
            setNotice({ kind: 'success', text: t('importedNotice') + result.title + ' → ' + result.workspaceTitle })
          }
        } catch (error) {
          if (alive.current) setNotice({ kind: 'error', text: errText(error) })
        } finally {
          if (alive.current) setBusy('')
        }
      }

      async function deleteRemote(fileName) {
        if (busy) return
        setPendingDelete(null)
        setBusy('delete')
        setNotice(null)
        try {
          const res = await api('delete', { fileName })
          if (!alive.current) return
          setData(res.state)
          setNotice({ kind: 'success', text: t('deletedNotice') })
        } catch (error) {
          if (alive.current) setNotice({ kind: 'error', text: errText(error) })
        } finally {
          if (alive.current) setBusy('')
        }
      }

      function toggle(id) {
        setSelected(prev => {
          const next = new Set(prev)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }

      function onDialogKeyDown(event) {
        if (event.key !== 'Tab') return
        const root = dialogRef.current
        if (!root) return
        const focusables = Array.from(root.querySelectorAll('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])'))
          .filter(element => !element.disabled && element.tabIndex !== -1 && element.getClientRects().length > 0)
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = document.activeElement
        if (event.shiftKey && (active === first || active === root)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          first.focus()
        }
      }

      const sessionRows = typeof props.useSessions === 'function' ? props.useSessions(state => state.byId) : null
      const sessions = (data?.sessions ?? []).map(session => {
        const row = sessionRows ? sessionRows[session.id] : null
        return {
          ...session,
          title: (row && (row.displayTitle || row.title)) || session.title,
          updatedAt: Number(row?.updatedAt) || session.updatedAt,
        }
      }).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      const query = search.trim().toLowerCase()
      const filteredSessions = sessions.filter(session => !query
        || String(session.title).toLowerCase().includes(query)
        || String(session.workspaceTitle).toLowerCase().includes(query))
      const validIdSet = new Set(sessions.map(session => session.id))
      const selectedValidIds = [...selected].filter(id => validIdSet.has(id))
      const sharedSelectedCount = sessions.filter(session => selectedValidIds.includes(session.id) && session.shared).length

      const busyLabel = busy === 'config' ? t('busyConfig')
        : busy === 'refresh' ? t('busyRefresh')
        : busy === 'upload' ? t('busyUpload')
        : busy === 'import' ? t('busyImport')
        : busy === 'delete' ? t('busyDelete')
        : busy

      function field(label, input) {
        return h('label', { className: 'dshcs-field' },
          h('span', { className: 'dshcs-label' }, label),
          input,
        )
      }

      const configSection = form ? h('div', { className: 'dshcs-section' },
        h('div', { className: 'dshcs-section-head' }, h('span', { className: 'dshcs-section-title' }, t('configTitle'))),
        h('div', { className: 'dshcs-grid' },
          field(t('urlLabel'), h('input', { className: 'dshcs-input', value: form.url, spellCheck: false, disabled: !!busy, onChange: e => updateForm('url', e.target.value) })),
          field(t('usernameLabel'), h('input', { className: 'dshcs-input', value: form.username, spellCheck: false, autoComplete: 'off', disabled: !!busy, onChange: e => updateForm('username', e.target.value) })),
          field(t('passwordLabel'), h('input', { className: 'dshcs-input', type: 'password', value: form.password, autoComplete: 'new-password', disabled: !!busy, placeholder: data?.config?.hasPassword ? t('passwordPlaceholder') : '', onChange: e => updateForm('password', e.target.value) })),
          field(t('passphraseLabel'), h('input', { className: 'dshcs-input', type: 'password', value: form.passphrase, autoComplete: 'new-password', disabled: !!busy, placeholder: data?.config?.passphraseSet ? t('passphrasePlaceholder') : '', onChange: e => updateForm('passphrase', e.target.value) })),
          field(t('folderLabel'), h('input', { className: 'dshcs-input', value: form.folder, spellCheck: false, disabled: !!busy, onChange: e => updateForm('folder', e.target.value) })),
          field(t('deviceLabel'), h('input', { className: 'dshcs-input', value: form.deviceName, spellCheck: false, disabled: !!busy, onChange: e => updateForm('deviceName', e.target.value) })),
        ),
        h('div', { className: 'dshcs-muted', style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 } },
          h('span', null, t('passwordHint')),
          h('span', null, t('passphraseHint')),
          h('span', null, data?.config?.passphraseSet ? t('passphraseStateSet') : t('passphraseStateUnset')),
        ),
        h('div', { className: 'dshcs-actions', style: { justifyContent: 'space-between' } },
          h('label', { className: 'dshcs-check' },
            h('input', { type: 'checkbox', checked: !!form.autoPull, disabled: !!busy, onChange: e => updateForm('autoPull', e.target.checked) }),
            h('span', null, t('autoPullLabel')),
          ),
          h('button', { type: 'button', className: 'dshcs-btn dshcs-btn-primary', disabled: !!busy, onClick: saveConfig }, t('saveTest')),
        ),
        h('div', { className: 'dshcs-muted', style: { marginTop: 6 } }, t('autoPullNote')),
        (data?.config?.passphraseSet || data?.config?.hasPassword) ? h('div', { className: 'dshcs-actions' },
          data?.config?.passphraseSet ? h('button', { type: 'button', className: 'dshcs-btn', disabled: !!busy, onClick: clearPassphrase }, t('clearPassphrase')) : null,
          data?.config?.hasPassword ? h('button', { type: 'button', className: 'dshcs-btn', disabled: !!busy, onClick: resetConfig }, t('clearSavedConfig')) : null,
        ) : null,
      ) : null

      const localSection = h('div', { className: 'dshcs-section' },
        h('div', { className: 'dshcs-section-head' },
          h('span', { className: 'dshcs-section-title' }, t('localTitle') + '（' + sessions.length + '）'),
          h('span', { className: 'dshcs-muted' }, t('selectedPrefix') + ' ' + selectedValidIds.length),
        ),
        h('div', { className: 'dshcs-toolbar' },
          h('input', { className: 'dshcs-input', value: search, placeholder: t('searchPlaceholder'), 'aria-label': t('searchPlaceholder'), disabled: !!busy, onChange: e => setSearch(e.target.value) }),
          h('button', { type: 'button', className: 'dshcs-btn', disabled: !!busy || filteredSessions.length === 0, onClick: () => setSelected(prev => { const next = new Set(prev); for (const s of filteredSessions) next.add(s.id); return next }) }, query ? t('selectFiltered') + '（' + filteredSessions.length + '）' : t('selectAll')),
          h('button', { type: 'button', className: 'dshcs-btn', disabled: !!busy || selectedValidIds.length === 0, onClick: () => setSelected(new Set()) }, t('clear')),
          h('button', { type: 'button', className: 'dshcs-btn dshcs-btn-primary', disabled: !!busy || selectedValidIds.length === 0, onClick: uploadSelected }, (sharedSelectedCount > 0 ? t('updateUpload') : t('upload')) + '（' + selectedValidIds.length + '）'),
        ),
        h('div', { className: 'dshcs-list' },
          filteredSessions.length === 0
            ? h('div', { className: 'dshcs-empty' }, t('noLocal'))
            : filteredSessions.map(session => h('label', { key: session.id, className: 'dshcs-row' },
                h('input', { type: 'checkbox', checked: selected.has(session.id), disabled: !!busy, onChange: () => toggle(session.id) }),
                h('div', { className: 'dshcs-row-main' },
                  h('div', { className: 'dshcs-row-title', title: session.title }, session.title),
                  h('div', { className: 'dshcs-row-meta' },
                    h('span', null, session.workspaceTitle || '未分组'),
                    session.importedFrom ? h('span', { className: 'dshcs-badge' }, t('importedFromBadge') + ' ' + session.importedFrom) : null,
                    session.shared ? h('span', { className: 'dshcs-badge dshcs-badge-ok' }, t('shared')) : null,
                    session.shared ? h('span', null, t('lastUpload') + ' ' + fmtTime(session.shared.uploadedAt)) : null,
                  ),
                ),
              )),
        ),
      )

      const remote = data?.remote ?? []
      const lastPull = data?.lastAutoPull ?? null
      const lastPullLine = lastPull
        ? t('lastAutoPull') + ' ' + (lastPull.imported?.length ?? 0)
          + ((lastPull.errors?.length ?? 0) > 0 ? '，' + t('lastAutoPullErrors') + ' ' + lastPull.errors.length : '')
          + ((lastPull.skipped ?? 0) > 0 ? '，' + t('lastAutoPullSkipped') + ' ' + lastPull.skipped : '')
          + (fmtTime(lastPull.at) ? '（' + fmtTime(lastPull.at) + '）' : '')
        : t('lastAutoPullNone')
      const lastPullErrorLine = lastPull && Array.isArray(lastPull.errors) && lastPull.errors.length > 0
        ? lastPull.errors.slice(0, 2).map(item => errText(item.error)).join('；')
        : ''
      const remoteBusy = busy === 'refresh' || busy === 'config'

      const remoteSection = h('div', { className: 'dshcs-section' },
        h('div', { className: 'dshcs-section-head' },
          h('span', { className: 'dshcs-section-title' }, t('remoteTitle') + '（' + remote.length + '）'),
          h('button', { type: 'button', className: 'dshcs-btn', disabled: !!busy || !form, onClick: refreshCloud }, t('refresh')),
        ),
        h('div', { className: 'dshcs-muted', style: { marginBottom: 4 } }, lastPullLine),
        lastPullErrorLine ? h('div', { className: 'dshcs-row-meta', style: { color: 'var(--dsw-alias-state-error-primary)', marginBottom: 4 } }, lastPullErrorLine) : null,
        h('div', { className: 'dshcs-toolbar' },
          h('span', { className: 'dshcs-muted' }, t('targetWorkspace')),
          h('select', { className: 'dshcs-input', style: { maxWidth: 260 }, value: workspaceId, disabled: !!busy, 'aria-label': t('targetWorkspace'), onChange: e => setWorkspaceId(e.target.value) },
            h('option', { value: '' }, t('cloudWorkspaceAuto')),
            (data?.workspaces ?? []).map(workspace => h('option', { key: workspace.id, value: workspace.id }, workspace.title)),
          ),
        ),
        h('div', { className: 'dshcs-muted', style: { marginBottom: 6 } }, t('mergeHint')),
        h('div', { className: 'dshcs-list', 'aria-busy': remoteBusy ? 'true' : 'false' },
          remote.length === 0
            ? (remoteError
                ? h('div', { className: 'dshcs-empty dshcs-empty-error', role: 'alert' },
                    h('div', null, t('remoteError') + '：' + remoteError),
                    h('div', { className: 'dshcs-actions', style: { justifyContent: 'center' } },
                      h('button', { type: 'button', className: 'dshcs-btn', disabled: !!busy, onClick: refreshCloud }, t('retry')),
                    ),
                  )
                : remoteBusy
                  ? h('div', { className: 'dshcs-empty', role: 'status' }, t('remoteLoading'))
                  : h('div', { className: 'dshcs-empty' }, t('nothingRemote') + ' ' + t('remoteEmptyHint')))
            : [
                remoteError ? h('div', { key: 'remote-error', className: 'dshcs-error-row', role: 'alert' }, t('remoteError') + '：' + remoteError) : null,
                ...remote.map(item => h('div', { key: item.fileName, className: 'dshcs-remote-block' },
                  h('div', { className: 'dshcs-remote-row' },
                    h('div', { className: 'dshcs-row-main' },
                      h('div', { className: 'dshcs-row-title', title: item.title }, item.title),
                      h('div', { className: 'dshcs-row-meta' },
                        h('span', { className: badgeClass(item.status) }, statusLabel(t, item.status)),
                        h('span', null, item.sourceDevice || '未知设备'),
                        h('span', null, fmtTime(item.updatedAt)),
                        h('span', null, fmtNumber(item.eventCount) + ' ' + t('events')),
                        item.attachmentCount > 0 ? h('span', null, fmtNumber(item.attachmentCount) + ' ' + t('attachments')) : null,
                        item.size > 0 ? h('span', null, fmtBytes(item.size)) : null,
                      ),
                      item.error ? h('div', { className: 'dshcs-row-meta', style: { color: 'var(--dsw-alias-state-error-primary)' } }, item.error) : null,
                    ),
                    h('div', { className: 'dshcs-remote-actions' },
                      item.isOwn
                        ? h('button', { type: 'button', className: 'dshcs-btn dshcs-btn-danger', disabled: !!busy, onClick: () => setPendingDelete(item.fileName) }, t('deleteOwn'))
                        : [
                            h('button', {
                              key: 'import', type: 'button', className: 'dshcs-btn dshcs-btn-primary', disabled: !!busy || item.status === 'imported' || item.status === 'error',
                              onClick: () => importRemote(item.fileName, false),
                            }, item.status === 'update' ? t('importUpdate') : t('importBtn')),
                            (item.status === 'new' || item.status === 'update')
                              ? h('button', {
                                  key: 'copy', type: 'button', className: 'dshcs-btn', disabled: !!busy,
                                  onClick: () => importRemote(item.fileName, true),
                                }, t('saveCopy'))
                              : null,
                          ],
                    ),
                  ),
                  pendingDelete === item.fileName ? h('div', { className: 'dshcs-delete-confirm', role: 'group', 'aria-label': t('deleteConfirmTitle') },
                    h('div', { className: 'dshcs-delete-title' }, t('deleteConfirmTitle')),
                    h('div', { className: 'dshcs-muted' }, t('deleteConfirmHint')),
                    h('div', { className: 'dshcs-actions', style: { marginTop: 0 } },
                      h('button', { type: 'button', className: 'dshcs-btn', disabled: !!busy, onClick: () => setPendingDelete(null) }, t('keep')),
                      h('button', { type: 'button', className: 'dshcs-btn dshcs-btn-danger', disabled: !!busy, onClick: () => deleteRemote(item.fileName) }, t('confirmDeleteCloud')),
                    ),
                  ) : null,
                )),
              ],
        ),
      )

      return h('div', {
        className: 'dshcs-backdrop', role: 'presentation',
        onMouseDown: event => { if (event.target === event.currentTarget && !busy) attemptClose() },
      },
        h('div', {
          className: 'dshcs-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dshcs-title',
          tabIndex: -1, ref: dialogRef, onKeyDown: onDialogKeyDown, onMouseDown: event => event.stopPropagation(),
        },
          h('style', null, CSS),
          h('div', { className: 'dshcs-head' },
            h('div', null,
              h('div', { id: 'dshcs-title', className: 'dshcs-title' }, t('title')),
              h('div', { className: 'dshcs-sub' }, t('subtitle')),
            ),
            h('button', { type: 'button', className: 'dshcs-btn dshcs-btn-ghost', 'aria-label': t('close'), title: t('close'), disabled: !!busy, onClick: attemptClose }, '✕'),
          ),
          h('div', { className: 'dshcs-body' },
            notice ? h('div', { className: 'dshcs-notice dshcs-notice-' + notice.kind, role: notice.kind === 'error' ? 'alert' : 'status' }, notice.text) : null,
            busy ? h('div', { className: 'dshcs-busy', role: 'status' }, t('busyPrefix') + ' ' + busyLabel) : null,
            !data && !notice ? h('div', { className: 'dshcs-empty' }, t('loading')) : null,
            data ? configSection : null,
            data ? localSection : null,
            data ? remoteSection : null,
            data ? h('div', { className: 'dshcs-footer' }, t('securityHint')) : null,
          ),
        ),
      )
    }

    function CloudSyncOverlay(props) {
      const snapshot = useSyncExternalStore(subscribeModal, modalSnapshot, modalSnapshot)
      if (!snapshot.open) return null
      return h(CloudSyncDialog, { t: props.t, useSessions: props.useSessions, preselect: snapshot.preselect, token: snapshot.token })
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'dsh-cloud-sync.overlay', locale: NS, order: 200,
        }, CloudSyncOverlay))
        ctx.slots.inject('sidebar.workspaces.header.action', () => ctx.slots.register({
          name: 'sidebar.workspaces.header.action', id: 'dsh-cloud-sync.open', locale: NS, order: 50,
        }, CloudSidebarButton))
        ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.row.action', id: 'dsh-cloud-sync.row', locale: NS, order: 50,
        }, CloudRowButton))
      },
    }
  },
})
