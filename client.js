/*
 * 会话看板
 * Copyright (C) 2026 刘俊彦（字镇朴）
 *
 * 本文件是「会话看板」的一部分。
 *
 * 本程序是自由软件：你可以按照自由软件基金会发布的 GNU Affero 通用公共许可证
 * （第 3 版或你选择的任何更高版本）的条款重新分发和/或修改它。
 *
 * 本程序的分发是希望它有用，但不提供任何担保；甚至不包括对适销性或特定用途
 * 适用性的默示担保。详情请参阅 GNU Affero 通用公共许可证。
 *
 * 你应该已经随本程序收到一份 GNU Affero 通用公共许可证的副本。如果没有，
 * 请参阅 <https://www.gnu.org/licenses/>。
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
(function () {
  'use strict'

  var PACKAGE_NAME = '@dsh-local/view-c8b18e08-ac11-4ac3-a26e-f72d546fcd30'
  var PANEL_ID = 'session-board'
  var NS = 'sessionBoard'
  var CHANNEL = '/notes-board'
  var DRAFT_KEY_PREFIX = 'dsh.conversation.'
  var ANNOTATION_KEY_PREFIX = 'dsh.annotation.pending.v1.'
  var SUPPRESSION_KEY = 'dsh.sessionBoard.sent.v1'
  var LOCAL_SEEN_KEY = 'dsh.sessionBoard.localSeen.v1'
  var LEGACY_CLEANUP_KEY = 'dsh.sessionBoard.legacyCleanup.v1'
  var POLL_MS = 500
  var HOST_REFRESH_MS = 4000
  var LOCAL_GIT_BOARD_CHANNEL = '/local-git-board'
  var LOCAL_GIT_BOARD_PANEL_ID = '@dsh-local/view-c2a24130-5b33-4b7a-b593-a69ffa893d44:local-git-board'
  var LOCAL_GIT_BOARD_FILTER_EVENT = 'dsh-local-git-board:filter'
  var LOCAL_GIT_BOARD_ROOT_EVENT = 'dsh-local-git-board:root-changed'

  // Official 国务院办公厅 holiday arrangements for 2025–2027 (Beijing dates).
  // Weekend dates listed in MAKEUP_WORKDAYS are official working days (调休上班).
  var HOLIDAY_RANGES = [
    ['2025-01-01', '2025-01-01'],
    ['2025-01-28', '2025-02-04'],
    ['2025-04-04', '2025-04-06'],
    ['2025-05-01', '2025-05-05'],
    ['2025-05-31', '2025-06-02'],
    ['2025-10-01', '2025-10-08'],
    ['2026-01-01', '2026-01-03'],
    ['2026-02-15', '2026-02-23'],
    ['2026-04-04', '2026-04-06'],
    ['2026-05-01', '2026-05-05'],
    ['2026-06-19', '2026-06-21'],
    ['2026-09-25', '2026-09-27'],
    ['2026-10-01', '2026-10-07'],
    ['2027-01-01', '2027-01-03'],
    ['2027-02-05', '2027-02-13'],
    ['2027-04-03', '2027-04-05'],
    ['2027-05-01', '2027-05-05'],
    ['2027-06-09', '2027-06-09'],
    ['2027-09-15', '2027-09-15'],
    ['2027-10-01', '2027-10-07'],
  ]
  var MAKEUP_WORKDAYS = [
    '2025-01-26', '2025-02-08', '2025-04-27', '2025-09-28', '2025-10-11',
    '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10',
    '2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09',
  ]

  function pad2(value) {
    return value < 10 ? '0' + value : String(value)
  }

  function expandHolidayRanges(ranges) {
    var set = Object.create(null)
    for (var i = 0; i < ranges.length; i++) {
      var start = Date.parse(ranges[i][0] + 'T00:00:00Z')
      var end = Date.parse(ranges[i][1] + 'T00:00:00Z')
      for (var at = start; at <= end; at += 86400000) {
        set[new Date(at).toISOString().slice(0, 10)] = true
      }
    }
    return set
  }

  var HOLIDAYS = expandHolidayRanges(HOLIDAY_RANGES)
  var MAKEUP = Object.create(null)
  for (var makeupIndex = 0; makeupIndex < MAKEUP_WORKDAYS.length; makeupIndex++) {
    MAKEUP[MAKEUP_WORKDAYS[makeupIndex]] = true
  }

  /**
   * DeepSeek peak/off-peak status at one instant.
   * Peak: Beijing workday 9:00–12:00 or 14:00–18:00, excluding statutory holidays.
   */
  function peakInfo(nowMs) {
    var bj = new Date(nowMs + 8 * 3600000)
    var date = bj.getUTCFullYear() + '-' + pad2(bj.getUTCMonth() + 1) + '-' + pad2(bj.getUTCDate())
    var weekday = bj.getUTCDay()
    var minutes = bj.getUTCHours() * 60 + bj.getUTCMinutes()
    var clock = pad2(bj.getUTCHours()) + ':' + pad2(bj.getUTCMinutes())
    var holiday = HOLIDAYS[date] === true
    var makeup = MAKEUP[date] === true
    var workday = (weekday >= 1 && weekday <= 5) || makeup
    var inWindow = (minutes >= 540 && minutes < 720) || (minutes >= 840 && minutes < 1080)
    return {
      peak: !holiday && workday && inWindow,
      date: date,
      clock: clock,
      holiday: holiday,
      makeup: makeup,
      workday: workday,
    }
  }

  function dayStart(ms) {
    var d = new Date(ms)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
  }

  /** Last-activity tone: today / yesterday / this week (Mon-based) / earlier. */
  function activityBucket(updatedAt, nowMs) {
    var t = Number(updatedAt)
    if (!isFinite(t)) return 'earlier'
    var today = dayStart(nowMs)
    if (t >= today) return 'today'
    var yesterday = new Date(today)
    yesterday.setDate(yesterday.getDate() - 1)
    if (t >= yesterday.getTime()) return 'yesterday'
    var week = new Date(today)
    var offset = (week.getDay() + 6) % 7
    week.setDate(week.getDate() - offset)
    week.setHours(0, 0, 0, 0)
    if (t >= week.getTime()) return 'week'
    return 'earlier'
  }

  function errorText(error) {
    if (!error) return ''
    if (typeof error === 'string') return error
    var source = error.rpcError || error
    var code = source && source.code ? String(source.code) : ''
    var message = source && source.message ? String(source.message) : (error.message ? String(error.message) : '')
    if (code && message) return code + ': ' + message
    return message || String(error)
  }

  function requestLocalGitScan(connection, signal) {
    if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
      return Promise.reject(new Error('connection RPC is unavailable'))
    }
    return Promise.resolve()
      .then(function () {
        return connection.rpc.call(LOCAL_GIT_BOARD_CHANNEL, 'scan', {}, signal)
      })
      .then(function (result) {
        if (!result || result.ok !== true) {
          var failure = result && result.error
          throw new Error(failure ? (failure.code + ': ' + failure.message) : 'RPC failed')
        }
        var value = result.value
        return value && Array.isArray(value.repositories) ? value.repositories : []
      })
  }

  function repositoryWithinWorkspace(repositoryPath, workspacePath) {
    if (typeof repositoryPath !== 'string' || typeof workspacePath !== 'string' || workspacePath === '') {
      return false
    }
    var base = workspacePath.replace(/[\\/]+$/, '')
    if (base === '') {
      return repositoryPath.charAt(0) === '/' || repositoryPath.charAt(0) === '\\'
    }
    return repositoryPath === base
      || repositoryPath.indexOf(base + '/') === 0
      || repositoryPath.indexOf(base + '\\') === 0
  }

  function hasTrackedUncommittedChanges(repository) {
    var files = repository && repository.changes && Array.isArray(repository.changes.files)
      ? repository.changes.files
      : []
    for (var i = 0; i < files.length; i += 1) {
      var file = files[i]
      if (!file || file.untracked) continue
      if (file.staged || file.unstaged || file.conflicted) return true
    }
    return false
  }

  function hasUnpushedCommits(repository) {
    return !!repository
      && typeof repository.upstream === 'string'
      && repository.upstream !== ''
      && typeof repository.ahead === 'number'
      && repository.ahead > 0
  }

  function summarizeWorkspaceGitRepositories(repositories, workspacePath) {
    var result = { uncommitted: 0, unpushed: 0 }
    if (!Array.isArray(repositories)) return result
    for (var i = 0; i < repositories.length; i += 1) {
      var repository = repositories[i]
      if (!repository || !repositoryWithinWorkspace(repository.path, workspacePath)) continue
      if (hasTrackedUncommittedChanges(repository)) result.uncommitted += 1
      if (hasUnpushedCommits(repository)) result.unpushed += 1
    }
    return result
  }

  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) {
      return '[' + value.map(stableStringify).join(',') + ']'
    }
    var keys = Object.keys(value).sort()
    return '{' + keys.map(function (key) {
      return JSON.stringify(key) + ':' + stableStringify(value[key])
    }).join(',') + '}'
  }

  function contentKey(entry) {
    return stableStringify([entry.kind, entry.sessionId, entry.text, entry.order, entry.annotation || null])
  }

  function compareEntries(a, b) {
    if (a.kind !== b.kind) return a.kind === 'draft' ? -1 : 1
    if (a.order !== b.order) return a.order - b.order
    var created = String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    if (created !== 0) return created
    return String(a.id).localeCompare(String(b.id))
  }

  function entriesSignature(entries) {
    return entries.map(function (entry) { return entry.id + '@' + entry.updatedAt }).join('|')
  }

  function readStoredObject(key) {
    if (typeof localStorage === 'undefined') return {}
    try {
      var raw = localStorage.getItem(key)
      if (!raw) return {}
      var value = JSON.parse(raw)
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
      var out = {}
      for (var id in value) {
        if (Object.prototype.hasOwnProperty.call(value, id) && typeof value[id] === 'string') out[id] = value[id]
      }
      return out
    } catch (_error) {
      return {}
    }
  }

  function writeStoredObject(key, value) {
    if (typeof localStorage === 'undefined') return
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch (_error) { /* storage unavailable */ }
  }

  function readSuppressionMap() {
    return readStoredObject(SUPPRESSION_KEY)
  }

  function writeSuppressionMap(map) {
    writeStoredObject(SUPPRESSION_KEY, map)
  }

  function readLocalSeen() {
    var stored = readStoredObject(LOCAL_SEEN_KEY)
    var out = {}
    Object.keys(stored).forEach(function (id) { out[id] = true })
    return out
  }

  function writeLocalSeen(seen) {
    var strings = {}
    Object.keys(seen).forEach(function (id) { strings[id] = '1' })
    writeStoredObject(LOCAL_SEEN_KEY, strings)
  }

  function readLegacyCleanupDone() {
    if (typeof localStorage === 'undefined') return false
    try {
      return localStorage.getItem(LEGACY_CLEANUP_KEY) === '1'
    } catch (_error) {
      return false
    }
  }

  function writeLegacyCleanupDone() {
    if (typeof localStorage === 'undefined') return
    try {
      localStorage.setItem(LEGACY_CLEANUP_KEY, '1')
    } catch (_error) { /* storage unavailable */ }
  }

  function parseDraftValue(raw) {
    try {
      var stored = JSON.parse(raw)
      if (!stored || typeof stored !== 'object') return ''
      if (!Object.prototype.hasOwnProperty.call(stored, 'draft')) return ''
      var draft = stored.draft
      if (typeof draft === 'string') return draft
      if (draft && typeof draft === 'object' && typeof draft.text === 'string') return draft.text
      return ''
    } catch (_error) {
      return ''
    }
  }

  function parseAnnotationList(raw) {
    try {
      var value = JSON.parse(raw)
      if (!Array.isArray(value)) return []
      return value.filter(function (item) {
        return item !== null && typeof item === 'object'
          && typeof item.id === 'string' && item.id !== ''
          && typeof item.text === 'string' && item.text !== ''
      })
    } catch (_error) {
      return []
    }
  }

  function normalizeAnnotation(item) {
    var annotation = {
      id: item.id,
      text: item.text,
      note: typeof item.note === 'string' ? item.note : '',
      mode: item.mode === 'ok' || item.mode === 'yes' ? item.mode : 'ask',
    }
    if (typeof item.sourceUrl === 'string' && item.sourceUrl !== '') annotation.sourceUrl = item.sourceUrl
    if (typeof item.sourcePath === 'string' && item.sourcePath !== '') annotation.sourcePath = item.sourcePath
    if (typeof item.seqKey === 'string') annotation.seqKey = item.seqKey
    if (typeof item.rowHead === 'string') annotation.rowHead = item.rowHead
    if (typeof item.textOffset === 'number' && isFinite(item.textOffset)) annotation.textOffset = item.textOffset
    if (typeof item.ctxBefore === 'string') annotation.ctxBefore = item.ctxBefore
    if (typeof item.ctxAfter === 'string') annotation.ctxAfter = item.ctxAfter
    if (item.context && typeof item.context === 'object' && typeof item.context.block === 'string') {
      annotation.context = item.context
    }
    return annotation
  }

  /** Import every composer draft and pending annotation currently saved by the browser. */
  function buildLocalEntries() {
    var entries = []
    if (typeof localStorage === 'undefined') return entries
    var keys = []
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i)
        if (typeof key === 'string' && key !== '') keys.push(key)
      }
    } catch (_error) {
      return entries
    }
    for (var j = 0; j < keys.length; j++) {
      var storageKey = keys[j]
      if (storageKey.indexOf(DRAFT_KEY_PREFIX) === 0) {
        var sessionId = storageKey.slice(DRAFT_KEY_PREFIX.length)
        if (sessionId === '') continue
        var rawDraft = null
        try { rawDraft = localStorage.getItem(storageKey) } catch (_error) { rawDraft = null }
        if (rawDraft === null) continue
        var text = parseDraftValue(rawDraft)
        if (text.trim() === '') continue
        entries.push({
          id: 'draft:' + sessionId,
          kind: 'draft',
          sessionId: sessionId,
          text: text,
          order: 0,
          annotation: null,
        })
        continue
      }
      if (storageKey.indexOf(ANNOTATION_KEY_PREFIX) === 0) {
        var encoded = storageKey.slice(ANNOTATION_KEY_PREFIX.length)
        if (encoded === '') continue
        var annotationSessionId
        try {
          annotationSessionId = decodeURIComponent(encoded)
        } catch (_error) {
          continue
        }
        var rawList = null
        try { rawList = localStorage.getItem(storageKey) } catch (_error) { rawList = null }
        if (rawList === null) continue
        var quotes = parseAnnotationList(rawList)
        for (var q = 0; q < quotes.length; q++) {
          entries.push({
            id: 'annotation:' + annotationSessionId + ':' + quotes[q].id,
            kind: 'annotation',
            sessionId: annotationSessionId,
            text: quotes[q].text,
            order: q,
            annotation: normalizeAnnotation(quotes[q]),
          })
        }
      }
    }
    return entries
  }

  function parseTargetValue(value) {
    if (typeof value !== 'string' || value.length < 3) return null
    if (value.slice(0, 2) === 's:') return { kind: 'session', id: value.slice(2) }
    if (value.slice(0, 2) === 'w:') return { kind: 'workspace', id: value.slice(2) }
    return null
  }

  function shortId(id) {
    var text = String(id || '')
    return text.length <= 16 ? text : text.slice(0, 7) + '…' + text.slice(-5)
  }

  function formatClock(value) {
    var ms = Date.parse(String(value || ''))
    if (!isFinite(ms)) return ''
    var d = new Date(ms)
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }

  function previewText(text, max) {
    var chars = Array.from(String(text === undefined || text === null ? '' : text))
    if (chars.length <= max) return chars.join('')
    return chars.slice(0, max).join('') + '…'
  }

  function composeSendText(entry, t) {
    if (entry.kind === 'draft') return String(entry.text || '')
    var annotation = entry.annotation || {}
    var quote = String(annotation.text || entry.text || '')
    var block = quote.split('\n').map(function (line) { return '> ' + line }).join('\n')
    var note = typeof annotation.note === 'string' ? annotation.note.trim() : ''
    if (note !== '') block += '\n\n' + t('annotation.composeNote', { note: note })
    return block
  }

  function promptSession(sessions, sessionId, text, onAccepted) {
    var reference = sessions.retain(sessionId, { source: 'sessionBoard', connection: false })
    var released = false
    function release() {
      if (released) return
      released = true
      try { reference.release() } catch (_error) { /* already released */ }
    }
    return Promise.resolve(reference.ready).then(function () {
      return reference.binding.session.prompt([{ type: 'text', text: text }], 'queue')
    }).then(function (result) {
      if (!result || !result.ok) {
        var failure = result && result.error
        var message = failure
          ? ((failure.code ? failure.code + ': ' : '') + (failure.message || ''))
          : 'prompt failed'
        throw new Error(message || 'prompt failed')
      }
      if (typeof onAccepted === 'function') {
        try { onAccepted(reference) } catch (_error) { /* source sync must not fail the send */ }
      }
      release()
      return result
    }, function (error) {
      release()
      throw error
    })
  }

  /**
   * Browser-side tracker: scans the browser's draft/annotation stores, mirrors
   * changed content into the Host notes_board domain through the RPC channel.
   */
  function createBoardController(options) {
    var connection = options.connection
    var sessions = options.sessions
    var conversation = options.conversation
    var state = { entries: [], status: 'loading', error: null, lastSyncAt: 0 }
    var listeners = []
    var host = Object.create(null)
    var initialized = false
    var syncing = false
    var refreshing = false
    var stopped = true
    var pollTimer = null
    var refreshTimer = null
    var currentSignature = ''
    var suppressions = readSuppressionMap()
    var seenLocal = readLocalSeen()
    var pendingDeletes = Object.create(null)

    function publish(patch) {
      var next = Object.assign({}, state, patch)
      var changed = next.status !== state.status || next.error !== state.error
      if (patch.entries !== undefined) {
        var signature = entriesSignature(patch.entries)
        if (signature !== currentSignature) {
          changed = true
          currentSignature = signature
        }
      }
      state = next
      if (!changed) return
      var snapshot = listeners.slice()
      for (var i = 0; i < snapshot.length; i++) {
        try { snapshot[i]() } catch (_error) { /* listener isolation */ }
      }
    }

    function call(endpoint, payload) {
      if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
        return Promise.reject(new Error('connection RPC is unavailable'))
      }
      return Promise.resolve().then(function () {
        return connection.rpc.call(CHANNEL, endpoint, payload)
      }).then(function (result) {
        if (!result || !result.ok) {
          var failure = result && result.error
          throw new Error(failure ? (failure.code + ': ' + failure.message) : 'RPC failed')
        }
        return result.value
      })
    }

    function queueDelete(id) {
      if (!host[id]) return
      delete host[id]
      pendingDeletes[id] = true
    }

    async function flushPendingDeletes() {
      var ids = Object.keys(pendingDeletes)
      if (ids.length === 0) return
      for (var start = 0; start < ids.length; start += 200) {
        var batch = ids.slice(start, start + 200)
        await call('delete', { ids: batch })
        for (var i = 0; i < batch.length; i++) delete pendingDeletes[batch[i]]
      }
    }

    function visibleEntries() {
      return Object.keys(host).map(function (id) { return host[id] }).sort(compareEntries)
    }

    async function sync() {
      if (stopped || syncing || refreshing) return
      syncing = true
      try {
        if (!initialized) {
          var listed = await call('list', {})
          host = Object.create(null)
          var hosted = listed && Array.isArray(listed.entries) ? listed.entries : []
          for (var i = 0; i < hosted.length; i++) {
            if (hosted[i] && typeof hosted[i].id === 'string') host[hosted[i].id] = hosted[i]
          }
          initialized = true
        }
        var local = buildLocalEntries()
        var localById = Object.create(null)
        for (var j = 0; j < local.length; j++) localById[local[j].id] = local[j]
        var suppressionsChanged = false
        Object.keys(suppressions).forEach(function (id) {
          var localEntry = localById[id]
          if (!localEntry) {
            delete suppressions[id]
            suppressionsChanged = true
            queueDelete(id)
          } else if (suppressions[id] !== contentKey(localEntry)) {
            delete suppressions[id]
            suppressionsChanged = true
          }
        })
        Object.keys(seenLocal).forEach(function (id) {
          if (localById[id]) return
          if (suppressions[id] !== undefined) {
            delete suppressions[id]
            suppressionsChanged = true
          }
          queueDelete(id)
          delete seenLocal[id]
        })
        if (suppressionsChanged) writeSuppressionMap(suppressions)
        // 旧版本从看板「移除」只抑制再次导入，没有清掉源批注/草稿；新语义下
        // 移除会同步清源，这里顺便把仍与抑制指纹匹配的旧源清理掉。
        Object.keys(suppressions).forEach(function (id) {
          var localEntry = localById[id]
          if (!localEntry || suppressions[id] !== contentKey(localEntry)) return
          clearSource(localEntry, localEntry.sessionId)
        })
        Object.keys(suppressions).forEach(function (id) {
          if (host[id] && suppressions[id] === contentKey(host[id])) queueDelete(id)
        })
        var legacyCleanupNeeded = !readLegacyCleanupDone()
        if (legacyCleanupNeeded) {
          Object.keys(host).forEach(function (id) {
            if (!localById[id] && !pendingDeletes[id]) queueDelete(id)
          })
        }
        await flushPendingDeletes()
        var upserts = []
        Object.keys(localById).forEach(function (id) {
          var entry = localById[id]
          if (suppressions[id] === contentKey(entry)) return
          var existing = host[id]
          if (!existing || contentKey(existing) !== contentKey(entry)) {
            upserts.push({
              id: entry.id,
              kind: entry.kind,
              sessionId: entry.sessionId,
              text: entry.text,
              order: entry.order,
              annotation: entry.annotation || null,
            })
          }
        })
        if (upserts.length > 0) {
          publish({ status: 'saving', error: null })
          for (var start = 0; start < upserts.length; start += 100) {
            var saved = await call('upsert', { entries: upserts.slice(start, start + 100) })
            var savedEntries = saved && Array.isArray(saved.entries) ? saved.entries : []
            for (var s = 0; s < savedEntries.length; s++) {
              if (savedEntries[s] && typeof savedEntries[s].id === 'string') {
                host[savedEntries[s].id] = savedEntries[s]
              }
            }
          }
        }
        var nextSeen = Object.create(null)
        Object.keys(localById).forEach(function (id) { nextSeen[id] = true })
        seenLocal = nextSeen
        writeLocalSeen(seenLocal)
        if (legacyCleanupNeeded) writeLegacyCleanupDone()
        publish({ entries: visibleEntries(), status: 'ready', error: null, lastSyncAt: Date.now() })
      } catch (error) {
        publish({ status: 'error', error: errorText(error) })
      } finally {
        syncing = false
      }
    }

    async function refresh() {
      if (stopped || refreshing || syncing) return
      refreshing = true
      try {
        var listed = await call('list', {})
        var hosted = listed && Array.isArray(listed.entries) ? listed.entries : []
        var nextHost = Object.create(null)
        for (var i = 0; i < hosted.length; i++) {
          if (!hosted[i] || typeof hosted[i].id !== 'string') continue
          if (pendingDeletes[hosted[i].id]) continue
          if (suppressions[hosted[i].id] === contentKey(hosted[i])) continue
          nextHost[hosted[i].id] = hosted[i]
        }
        host = nextHost
        initialized = true
        publish({ entries: visibleEntries(), status: 'ready', error: null, lastSyncAt: Date.now() })
      } catch (error) {
        if (state.status !== 'ready') publish({ status: 'error', error: errorText(error) })
      } finally {
        refreshing = false
      }
    }

    function onStorage() { void sync() }
    function onFocus() { void sync(); void refresh() }
    function onVisibility() {
      if (typeof document !== 'undefined' && !document.hidden) {
        void sync()
        void refresh()
      }
    }

    function start() {
      if (!stopped) return
      stopped = false
      void sync()
      pollTimer = setInterval(function () { void sync() }, POLL_MS)
      refreshTimer = setInterval(function () { void refresh() }, HOST_REFRESH_MS)
      window.addEventListener('storage', onStorage)
      window.addEventListener('focus', onFocus)
      document.addEventListener('visibilitychange', onVisibility)
    }

    function stop() {
      if (stopped) return
      stopped = true
      if (pollTimer !== null) clearInterval(pollTimer)
      if (refreshTimer !== null) clearInterval(refreshTimer)
      pollTimer = null
      refreshTimer = null
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }

    /** 清掉与保存项匹配的源草稿（后台会话也能清 localStorage）。 */
    function clearStoredDraft(sessionId, expectedText) {
      if (typeof localStorage === 'undefined') return false
      try {
        var key = DRAFT_KEY_PREFIX + sessionId
        var raw = localStorage.getItem(key)
        if (raw === null) return false
        var stored = JSON.parse(raw)
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return false
        var draft = stored.draft
        var text = typeof draft === 'string'
          ? draft
          : (draft && typeof draft === 'object' && typeof draft.text === 'string' ? draft.text : null)
        if (text !== expectedText) return false
        if (typeof draft === 'string') stored.draft = ''
        else stored.draft = { text: '', references: [] }
        localStorage.setItem(key, JSON.stringify(stored))
        return true
      } catch (_error) {
        return false
      }
    }

    function clearSource(entry, sessionId) {
      if (!entry) return
      if (entry.kind === 'annotation') {
        if (!entry.annotation || typeof entry.annotation.id !== 'string' || entry.annotation.id === '') return
        if (typeof window === 'undefined' || typeof CustomEvent !== 'function') return
        try {
          window.dispatchEvent(new CustomEvent('dsh-annotation:remove-pending', {
            detail: { sessionId: entry.sessionId, ids: [entry.annotation.id] },
          }))
        } catch (_error) { /* annotation source sync is best-effort */ }
        return
      }
      if (entry.kind !== 'draft') return
      var expected = String(entry.text || '')
      if (expected === '') return
      if (conversation && conversation.input) {
        var scoped
        try { scoped = sessions.scope(sessionId) } catch (_error) { scoped = undefined }
        if (scoped) {
          var input
          try { input = conversation.input.for(scoped) } catch (_error) { input = undefined }
          var snapshot
          if (input && input.state) {
            try { snapshot = input.state.getSnapshot() } catch (_error) { snapshot = undefined }
          }
          if (snapshot) {
            if (String(snapshot.draft || '') !== expected) return
            if (Array.isArray(snapshot.attachmentIds) && snapshot.attachmentIds.length > 0) return
            try { input.setDraft('') } catch (_error) { /* continue with storage fallback */ }
          }
        }
      }
      // A background session has no mounted composer to persist the write; clear
      // its stored draft directly so reopening it does not restore the sent text.
      clearStoredDraft(sessionId, expected)
    }

    async function sendToTarget(target, text, entry) {
      var created = false
      var sessionId
      if (target.kind === 'workspace') {
        sessionId = await sessions.create({ workspaceId: target.id })
        created = true
      } else {
        sessionId = target.id
      }
      await promptSession(sessions, sessionId, text, entry
        ? function () { clearSource(entry, sessionId) }
        : undefined)
      return { sessionId: sessionId, created: created }
    }

    async function markSent(entry) {
      if (!entry || typeof entry.id !== 'string') return
      suppressions[entry.id] = contentKey(entry)
      writeSuppressionMap(suppressions)
      pendingDeletes[entry.id] = true
      delete host[entry.id]
      publish({ entries: visibleEntries() })
      if (syncing || refreshing) return
      try {
        await flushPendingDeletes()
        publish({ entries: visibleEntries(), status: 'ready', error: null, lastSyncAt: Date.now() })
      } catch (error) {
        publish({ status: 'error', error: errorText(error) })
      }
    }

    function removeEntry(entry) {
      if (!entry) return Promise.resolve()
      clearSource(entry, entry.sessionId)
      return markSent(entry)
    }

    var store = {
      subscribe: function (listener) {
        listeners.push(listener)
        return function () {
          var index = listeners.indexOf(listener)
          if (index >= 0) listeners.splice(index, 1)
        }
      },
      getSnapshot: function () { return state },
    }

    return { store: store, start: start, stop: stop, sendToTarget: sendToTarget, markSent: markSent, removeEntry: removeEntry }
  }

  window.__ModuleLoader__.load({
    id: PACKAGE_NAME,
    factory: function (require) {
      var React = require('react')
      var ReactDOM = require('react-dom')
      var h = React.createElement
      var createPortal = ReactDOM.createPortal

      var zh = {
        'panel.title': '会话看板',
        'page.description': '每个工作区一列，按会话列出从输入框草稿和 dsh-annotation 待发送批注自动导入的保存内容。可从看板或会话中发送到选定会话，或在某个工作区新建会话发送。',
        back: '返回会话',
        'peak.title': 'DeepSeek 官方峰时',
        'offpeak.title': 'DeepSeek 官方空闲时段',
        'peak.rule': '北京时间工作日 9:00–12:00、14:00–18:00，法定节假日除外',
        'peak.beijingTime': '北京时间 {date} {time}',
        'sync.loading': '正在读取 Host 保存内容…',
        'sync.saving': '正在保存到 Host…',
        'sync.saved': '已保存到 Host 的 notes_board 存储',
        'sync.error': 'Host 保存不可用：{message}',
        'storage.hint': 'Host 存储：notes_board（默认 ~/.dsh/storages/notes_board.json）',
        'target.label': '发送目标',
        'target.placeholder': '选择会话或工作区…',
        'target.group.sessions': '发送到会话',
        'target.group.workspaces': '在工作区新建会话并发送',
        'target.sessionWithWorkspace': '{session}（{workspace}）',
        'target.newSession': '新建会话 · {workspace}',
        'board.noWorkspaces': '左侧栏里还没有工作区。创建或添加工作区后，这里会按工作区列出保存内容。',
        'board.columnCount': '{count} 个会话',
        'board.columnEmpty': '暂无保存内容',
        'git.linkTitle': '未提交 / 未推送',
        'git.linkLabel': '{numbers}：{workspace}；未提交 {uncommitted} 个仓库，未推送 {unpushed} 个仓库；打开 Git看板并筛选到该工作区',
        'columns.untitledWorkspace': '未命名工作区',
        'columns.ungrouped': '未分组',
        'entry.draft': '输入框草稿',
        'entry.annotation': '待发送批注',
        'entry.note': '批注：{note}',
        'mode.ask': '问',
        'mode.ok': '好',
        'mode.yes': '对',
        'send.label': '发送',
        'remove.label': '移除',
        'remove.hint': '从看板移除，并清除未改动的源草稿或待发送批注',
        'send.sending': '发送中…',
        'send.sentTo': '已发送到「{session}」',
        'send.sentNew': '已在新会话中发送（{workspace}）',
        'send.error': '发送失败：{message}',
        'bulk.button': '一键发送 {count}',
        'bulk.title': '一键发送确认',
        'bulk.body': '将把 {count} 条保存内容分别发回它们各自保存的会话，并开始新的对话轮次。',
        'bulk.peak': '当前是峰时，可能按峰时计费。',
        'bulk.ok': '全部发送',
        'activity.today': '今天',
        'activity.yesterday': '昨天',
        'activity.week': '本周',
        'activity.earlier': '更早',
        'activity.label': '最后活动：{bucket}',
        'session.unknown': '会话 {id}',
        'dock.title': '会话看板 · 保存内容',
        'dock.expand': '展开',
        'dock.collapse': '收起',
        'dock.trigger': '保存 {count}',
        'dock.close': '关闭',
        'confirm.title': '峰时发送确认',
        'confirm.body': '当前是 DeepSeek 峰时（北京时间工作日 9:00–12:00、14:00–18:00，法定节假日除外）。现在发送仍会成功，但可能按峰时计费。',
        'confirm.target': '发送到：{target}',
        'confirm.content': '内容预览',
        'confirm.cancel': '取消',
        'confirm.ok': '确认发送',
        'annotation.composeNote': '批注：{note}',
      }

      var en = {
        'panel.title': 'Session board',
        'page.description': 'One column per workspace, listing by session the saved content imported automatically from composer drafts and dsh-annotation pending annotations. Send it from the board or from a session to a chosen session, or to a new session in a workspace.',
        back: 'Back to conversation',
        'peak.title': 'DeepSeek official peak hours',
        'offpeak.title': 'DeepSeek official off-peak hours',
        'peak.rule': 'Beijing time, workdays 9:00–12:00 and 14:00–18:00, excluding statutory holidays',
        'peak.beijingTime': 'Beijing time {date} {time}',
        'sync.loading': 'Reading Host saved content…',
        'sync.saving': 'Saving to Host…',
        'sync.saved': 'Saved to the Host notes_board storage',
        'sync.error': 'Host storage unavailable: {message}',
        'storage.hint': 'Host storage: notes_board (default ~/.dsh/storages/notes_board.json)',
        'target.label': 'Send target',
        'target.placeholder': 'Choose a session or workspace…',
        'target.group.sessions': 'Send to a session',
        'target.group.workspaces': 'Start a new session in a workspace and send',
        'target.sessionWithWorkspace': '{session} ({workspace})',
        'target.newSession': 'New session · {workspace}',
        'board.noWorkspaces': 'No workspaces in the left sidebar yet. Once you create or add one, saved content is listed here by workspace.',
        'board.columnCount': '{count} session(s)',
        'board.columnEmpty': 'No saved content',
        'git.linkTitle': 'Uncommitted / Unpushed',
        'git.linkLabel': '{numbers}: {workspace}; {uncommitted} repositories with uncommitted changes, {unpushed} with unpushed commits; open Git board filtered to this workspace',
        'columns.untitledWorkspace': 'Untitled workspace',
        'columns.ungrouped': 'Ungrouped',
        'entry.draft': 'Composer draft',
        'entry.annotation': 'Pending annotation',
        'entry.note': 'Note: {note}',
        'mode.ask': 'Ask',
        'mode.ok': 'OK',
        'mode.yes': 'Yes',
        'send.label': 'Send',
        'remove.label': 'Remove',
        'remove.hint': 'Remove from the board and clear the unchanged source draft or pending annotation',
        'send.sending': 'Sending…',
        'send.sentTo': 'Sent to "{session}"',
        'send.sentNew': 'Sent in a new session ({workspace})',
        'send.error': 'Send failed: {message}',
        'bulk.button': 'Send all {count}',
        'bulk.title': 'Send all saved items?',
        'bulk.body': 'Sends {count} saved items back to their own saved sessions and starts new turns.',
        'bulk.peak': 'Peak hours are active; peak pricing may apply.',
        'bulk.ok': 'Send all',
        'activity.today': 'Today',
        'activity.yesterday': 'Yesterday',
        'activity.week': 'This week',
        'activity.earlier': 'Earlier',
        'activity.label': 'Last activity: {bucket}',
        'session.unknown': 'Session {id}',
        'dock.title': 'Session board · saved content',
        'dock.expand': 'Expand',
        'dock.collapse': 'Collapse',
        'dock.trigger': 'Saved {count}',
        'dock.close': 'Close',
        'confirm.title': 'Confirm peak-hour send',
        'confirm.body': 'It is currently DeepSeek peak hours (Beijing time, workdays 9:00–12:00 and 14:00–18:00, excluding statutory holidays). Sending still works but may be billed at peak rates.',
        'confirm.target': 'Send to: {target}',
        'confirm.content': 'Content preview',
        'confirm.cancel': 'Cancel',
        'confirm.ok': 'Confirm send',
        'annotation.composeNote': 'Note: {note}',
      }

      var CSS = `
.nb-dot { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--nb-tone, var(--dsw-alias-state-idle-primary)); }
.nb-dot[data-tone='today'] { --nb-tone: var(--dsw-alias-state-success-primary); }
.nb-dot[data-tone='yesterday'] { --nb-tone: var(--dsw-alias-state-warn-primary); }
.nb-dot[data-tone='week'] { --nb-tone: var(--dsw-alias-state-business-primary); }
.nb-dot[data-tone='earlier'] { --nb-tone: var(--dsw-alias-state-idle-primary); }
.nb-page { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 14px; line-height: 1.6; }
.nb-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; }
.nb-content { padding: 0 clamp(16px, 2.5vw, 28px) 24px; box-sizing: border-box; }
.nb-header { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding-top: 14px; margin-bottom: 8px; }
html[data-platform='darwin'] .nb-header { padding-top: calc(24px + var(--dsh-frame-top-clearance, 0px)); }
.nb-back { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; border: 0; padding: 0; background: none; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 12.5px; cursor: pointer; }
@media (hover: hover) { .nb-back:hover { color: var(--dsw-alias-label-primary); } }
.nb-title { margin: 0; font-size: 18px; line-height: 26px; font-weight: 500; }
.nb-description { margin: 0; max-width: 860px; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }
.nb-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 7px 10px; margin-bottom: 8px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
.nb-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.nb-peak-badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 9px; border-radius: 999px; font-size: 12px; line-height: 18px; font-weight: 500; white-space: nowrap; }
.nb-peak-badge[data-peak='true'] { color: var(--dsw-alias-state-warn-primary); background: var(--dsw-alias-state-warn-tertiary); }
.nb-peak-badge[data-peak='false'] { color: var(--dsw-alias-state-success-primary); background: var(--dsw-alias-state-success-tertiary); }
.nb-select { height: 32px; max-width: min(360px, 70vw); padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12.5px; }
.nb-select:focus-visible, .nb-button:focus-visible, .nb-back:focus-visible, .nb-link:focus-visible, .nb-git-link:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-alias-state-business-primary); outline-offset: 1px; border-radius: 4px; }
.nb-button { height: 28px; padding: 0 10px; border: 0; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); color: var(--dsw-alias-label-on-color, var(--dsw-alias-label-primary-foreground)); font: inherit; font-size: 12.5px; line-height: 20px; white-space: nowrap; cursor: pointer; }
@media (hover: hover) { .nb-button:not(:disabled):hover { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); filter: brightness(1.05); } }
.nb-button:disabled { opacity: 0.55; cursor: not-allowed; }
.nb-button-secondary { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
@media (hover: hover) { .nb-button-secondary:not(:disabled):hover { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2)); filter: none; } }
.nb-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0 0 8px; font-size: 11.5px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.nb-legend-item { display: inline-flex; align-items: center; gap: 5px; }
.nb-sync { margin-left: auto; font-size: 11.5px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.nb-columns { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 16px; overflow-x: visible; padding-bottom: 20px; }
.nb-column { flex: 1 1 320px; max-width: 520px; min-width: 0; display: flex; flex-direction: column; gap: 10px; box-sizing: border-box; padding: 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); }
.nb-column-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.nb-column-title { flex: 1 1 auto; min-width: 0; margin: 0; font-size: 14px; line-height: 22px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nb-git-link { position: relative; flex: none; border: 0; padding: 0; background: none; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11.5px; line-height: 18px; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer; }
.nb-git-link::after { content: ''; position: absolute; inset: -4px -3px; }
@media (hover: hover) { .nb-git-link:hover { color: var(--dsw-alias-label-primary); text-decoration: underline; text-underline-offset: 2px; } }
.nb-git-link:focus-visible { color: var(--dsw-alias-label-primary); text-decoration: underline; text-underline-offset: 2px; }
.nb-column-count { flex: none; font-size: 11.5px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.nb-column-empty { padding: 18px 10px; border: 0.5px dashed var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); text-align: center; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.nb-session { --nb-tone: var(--dsw-alias-state-idle-primary); display: flex; flex-direction: column; gap: 8px; padding-left: 10px; border-left: 3px solid var(--nb-tone); border-radius: 2px; }
.nb-session[data-tone='today'] { --nb-tone: var(--dsw-alias-state-success-primary); }
.nb-session[data-tone='yesterday'] { --nb-tone: var(--dsw-alias-state-warn-primary); }
.nb-session[data-tone='week'] { --nb-tone: var(--dsw-alias-state-business-primary); }
.nb-session[data-tone='earlier'] { --nb-tone: var(--dsw-alias-state-idle-primary); }
.nb-session-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.nb-session-title { flex: 1; min-width: 0; margin: 0; font-size: 13px; line-height: 20px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nb-session-activity { flex: none; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); }
.nb-entry { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-base); }
.nb-entry-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.nb-entry-kind { font-size: 11.5px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.nb-entry-mode { padding: 1px 6px; border-radius: 999px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); }
.nb-entry-time { margin-left: auto; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); }
.nb-entry-text { margin: 0; padding: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 12.5px; line-height: 1.65; color: var(--dsw-alias-label-primary); max-height: 260px; overflow: auto; }
.nb-entry-quote .nb-entry-text { padding-left: 8px; border-left: 2px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.nb-entry-note { font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-primary); white-space: pre-wrap; overflow-wrap: anywhere; }
.nb-entry-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.nb-status { font-size: 11.5px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.nb-status[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
.nb-status[data-tone='success'] { color: var(--dsw-alias-state-success-primary); }
.nb-empty { padding: 36px 16px; border: 0.5px dashed var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); text-align: center; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.nb-hint { margin: 18px 0 0; max-width: 900px; font-size: 12px; line-height: 19px; color: var(--dsw-alias-label-tertiary); }
.nb-dock { margin-top: 8px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.55; }
.nb-save-trigger { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 8px; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; }
.nb-save-trigger:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.nb-save-trigger:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -1px; }
.nb-save-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--dsw-alias-state-success-primary); }
.nb-save-dot[data-peak='true'] { background: var(--dsw-alias-state-warn-primary); }
.nb-save-popover { margin-top: 0; box-shadow: var(--dsw-shadow-lv3); overflow: auto; z-index: 1000; }
.nb-dock-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 6px 10px; }
.nb-dock-title { font-size: 12px; font-weight: 500; }
.nb-dock-actions { margin-left: auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.nb-link { border: 0; padding: 0; background: none; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.nb-link:disabled { opacity: 0.45; cursor: default; }
@media (hover: hover) { .nb-link:hover { color: var(--dsw-alias-label-primary); } }
.nb-dock-body { display: flex; flex-direction: column; gap: 8px; padding: 0 10px 10px; }
.nb-dock-target { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
.nb-dock-entry { padding: 8px 9px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-base); }
.nb-dock-entry .nb-entry-head { margin-bottom: 2px; }
.nb-dock-text { margin: 4px 0 6px; padding: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); max-height: 120px; overflow: auto; }
.nb-overlay { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--dsw-alias-bg-mask-1); }
.nb-modal { box-sizing: border-box; width: min(480px, 100%); max-height: 80vh; overflow: auto; padding: 20px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); }
.nb-modal h2 { margin: 0 0 8px; font-size: 16px; line-height: 24px; font-weight: 500; }
.nb-modal p { margin: 0 0 8px; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.nb-modal .nb-label { display: block; margin: 10px 0 4px; }
.nb-modal-preview { margin: 0 0 12px; padding: 8px 10px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); font: inherit; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 160px; overflow: auto; color: var(--dsw-alias-label-primary); }
.nb-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
`

      function useObservable(source) {
        var subscribe = React.useCallback(function (listener) {
          return source.subscribe(listener)
        }, [source])
        var getSnapshot = React.useCallback(function () {
          return source.getSnapshot()
        }, [source])
        return React.useSyncExternalStore(subscribe, getSnapshot)
      }

      function useNow(intervalMs) {
        var value = React.useState(function () { return Date.now() })
        var now = value[0]
        var setNow = value[1]
        React.useEffect(function () {
          var timer = setInterval(function () { setNow(Date.now()) }, intervalMs)
          return function () { clearInterval(timer) }
        }, [intervalMs])
        return now
      }

      function useWorkspaceGitRepositories(connection) {
        var state = React.useState({ ready: false, repositories: null })
        var snapshot = state[0]
        var setSnapshot = state[1]
        var aliveRef = React.useRef(true)
        React.useEffect(function () {
          aliveRef.current = true
          var controller = new AbortController()
          var scanning = false
          function refresh() {
            if (scanning || !aliveRef.current) return
            scanning = true
            requestLocalGitScan(connection, controller.signal).then(function (repositories) {
              scanning = false
              if (!aliveRef.current) return
              setSnapshot({ ready: true, repositories: repositories })
            }, function () {
              scanning = false
              if (!aliveRef.current) return
              setSnapshot({ ready: false, repositories: null })
            })
          }
          refresh()
          window.addEventListener('focus', refresh)
          window.addEventListener(LOCAL_GIT_BOARD_ROOT_EVENT, refresh)
          return function () {
            aliveRef.current = false
            window.removeEventListener('focus', refresh)
            window.removeEventListener(LOCAL_GIT_BOARD_ROOT_EVENT, refresh)
            controller.abort()
          }
        }, [connection])
        return snapshot
      }

      function syncLabel(state, t) {
        if (state.status === 'error') return t('sync.error', { message: state.error || '' })
        if (state.status === 'saving') return t('sync.saving')
        if (state.status === 'loading') return t('sync.loading')
        return t('sync.saved')
      }

      function buildTargetOptions(sessionsSnap, workspacesSnap, t, extraSessionId) {
        var workspaces = workspacesSnap && Array.isArray(workspacesSnap.items) ? workspacesSnap.items : []
        var titleByWorkspace = Object.create(null)
        var workspaceBySession = Object.create(null)
        for (var i = 0; i < workspaces.length; i++) {
          var workspace = workspaces[i]
          if (!workspace || !workspace.workspaceId) continue
          titleByWorkspace[workspace.workspaceId] = workspace.title || t('columns.untitledWorkspace')
          var ids = workspace.sessionIds || []
          for (var j = 0; j < ids.length; j++) workspaceBySession[ids[j]] = workspace.workspaceId
        }
        var archived = Object.create(null)
        var archivedIds = workspacesSnap && workspacesSnap.archivedSessionIds ? workspacesSnap.archivedSessionIds : []
        for (var a = 0; a < archivedIds.length; a++) archived[archivedIds[a]] = true
        var byId = sessionsSnap && sessionsSnap.byId ? sessionsSnap.byId : {}
        var ids2 = sessionsSnap && sessionsSnap.ids ? sessionsSnap.ids : []
        var rows = []
        var seen = Object.create(null)
        for (var k = 0; k < ids2.length; k++) {
          var id = ids2[k]
          var row = byId[id]
          if (!row || archived[id] || row.parentId) continue
          seen[id] = true
          rows.push({
            id: id,
            title: row.displayTitle || id,
            updatedAt: Number(row.updatedAt) || 0,
            workspaceTitle: titleByWorkspace[workspaceBySession[id]] || '',
          })
        }
        if (extraSessionId && !seen[extraSessionId]) {
          var extra = byId[extraSessionId]
          rows.unshift({
            id: extraSessionId,
            title: extra ? (extra.displayTitle || extraSessionId) : extraSessionId,
            updatedAt: extra ? Number(extra.updatedAt) || 0 : 0,
            workspaceTitle: titleByWorkspace[workspaceBySession[extraSessionId]] || '',
          })
        }
        rows.sort(function (x, y) { return y.updatedAt - x.updatedAt || String(x.id).localeCompare(String(y.id)) })
        var sessionOptions = rows.map(function (item) {
          return {
            value: 's:' + item.id,
            label: item.workspaceTitle
              ? t('target.sessionWithWorkspace', { session: item.title, workspace: item.workspaceTitle })
              : item.title,
          }
        })
        var workspaceOptions = workspaces.filter(function (workspace) {
          return workspace && workspace.workspaceId
        }).map(function (workspace) {
          return {
            value: 'w:' + workspace.workspaceId,
            label: t('target.newSession', { workspace: workspace.title || t('columns.untitledWorkspace') }),
          }
        })
        return { sessionOptions: sessionOptions, workspaceOptions: workspaceOptions }
      }

      function labelForTarget(target, sessionsSnap, workspacesSnap, t) {
        if (target.kind === 'session') {
          var row = sessionsSnap && sessionsSnap.byId ? sessionsSnap.byId[target.id] : null
          return row ? (row.displayTitle || target.id) : target.id
        }
        var items = workspacesSnap && Array.isArray(workspacesSnap.items) ? workspacesSnap.items : []
        for (var i = 0; i < items.length; i++) {
          if (items[i] && items[i].workspaceId === target.id) {
            return items[i].title || t('columns.untitledWorkspace')
          }
        }
        return t('columns.untitledWorkspace')
      }

      function buildColumns(entries, workspacesSnap, sessionsSnap, t) {
        var bySession = Object.create(null)
        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i]
          if (!bySession[entry.sessionId]) bySession[entry.sessionId] = []
          bySession[entry.sessionId].push(entry)
        }
        var workspaces = workspacesSnap && Array.isArray(workspacesSnap.items) ? workspacesSnap.items : []
        var workspaceOfSession = Object.create(null)
        var columns = []
        var columnByWorkspace = Object.create(null)
        for (var w = 0; w < workspaces.length; w++) {
          var workspace = workspaces[w]
          if (!workspace || !workspace.workspaceId) continue
          var column = {
            key: 'workspace:' + workspace.workspaceId,
            title: workspace.title || t('columns.untitledWorkspace'),
            path: workspace.path || '',
            sessions: [],
          }
          columns.push(column)
          columnByWorkspace[workspace.workspaceId] = column
          var ids = workspace.sessionIds || []
          for (var j = 0; j < ids.length; j++) workspaceOfSession[ids[j]] = workspace.workspaceId
        }
        var ungrouped = null
        var sessionIds = Object.keys(bySession)
        for (var s = 0; s < sessionIds.length; s++) {
          var sessionId = sessionIds[s]
          var workspaceId = workspaceOfSession[sessionId]
          var targetColumn = workspaceId !== undefined ? columnByWorkspace[workspaceId] : undefined
          if (!targetColumn) {
            if (!ungrouped) {
              ungrouped = { key: 'ungrouped', title: t('columns.ungrouped'), path: '', sessions: [] }
              columns.push(ungrouped)
            }
            targetColumn = ungrouped
          }
          var row = sessionsSnap && sessionsSnap.byId ? sessionsSnap.byId[sessionId] : null
          targetColumn.sessions.push({
            sessionId: sessionId,
            row: row || null,
            entries: bySession[sessionId].slice().sort(compareEntries),
          })
        }
        for (var c = 0; c < columns.length; c++) {
          columns[c].sessions.sort(function (a, b) {
            var ta = a.row ? Number(a.row.updatedAt) || 0 : 0
            var tb = b.row ? Number(b.row.updatedAt) || 0 : 0
            return tb - ta || String(a.sessionId).localeCompare(String(b.sessionId))
          })
        }
        return columns
      }

      function BoardIcon(props) {
        var size = props.size || 18
        return h('svg', {
          width: size, height: size, viewBox: '0 0 36 36', fill: 'none',
          'aria-hidden': 'true', focusable: 'false',
        },
        h('rect', { x: 5, y: 7, width: 7.5, height: 22, rx: 2, fill: 'currentColor', fillOpacity: 0.85 }),
        h('rect', { x: 14.25, y: 7, width: 7.5, height: 15, rx: 2, fill: 'currentColor', fillOpacity: 0.55 }),
        h('rect', { x: 23.5, y: 7, width: 7.5, height: 19, rx: 2, fill: 'currentColor', fillOpacity: 0.7 }),
        h('path', {
          d: 'M7.3 12H10.2M7.3 16H10.2M16.55 12H19.45M25.8 12H28.7M25.8 16H28.7',
          stroke: 'var(--dsw-alias-bg-base, #ffffff)', strokeWidth: 1.2, strokeLinecap: 'round', opacity: 0.9,
        }))
      }

      function ChevronLeftIcon(props) {
        var size = props.size || 14
        return h('svg', {
          width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
          'aria-hidden': 'true', focusable: 'false',
        }, h('path', {
          d: 'M10 3.5L5.5 8L10 12.5', stroke: 'currentColor', strokeWidth: 1.5,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }))
      }

      function TargetSelect(props) {
        var t = props.t
        var options = buildTargetOptions(props.sessionsSnap, props.workspacesSnap, t, props.extraSessionId)
        var children = []
        children.push(h('option', { key: 'placeholder', value: '', disabled: true }, t('target.placeholder')))
        if (options.sessionOptions.length > 0) {
          children.push(h('optgroup', { key: 'sessions', label: t('target.group.sessions') },
            options.sessionOptions.map(function (option) {
              return h('option', { key: option.value, value: option.value }, option.label)
            })))
        }
        if (options.workspaceOptions.length > 0) {
          children.push(h('optgroup', { key: 'workspaces', label: t('target.group.workspaces') },
            options.workspaceOptions.map(function (option) {
              return h('option', { key: option.value, value: option.value }, option.label)
            })))
        }
        return h('select', {
          id: props.id,
          className: props.className || 'nb-select',
          value: props.value,
          'aria-label': props.label || t('target.label'),
          onChange: function (event) { props.onChange(event.target.value) },
        }, children)
      }

      function PeakConfirmDialog(props) {
        var t = props.t
        var titleId = React.useId()
        var okRef = React.useRef(null)
        var onCancel = props.onCancel
        React.useEffect(function () {
          if (okRef.current && typeof okRef.current.focus === 'function') okRef.current.focus()
          function onKey(event) {
            if (event.key === 'Escape') {
              event.preventDefault()
              onCancel()
            }
          }
          window.addEventListener('keydown', onKey)
          return function () { window.removeEventListener('keydown', onKey) }
        }, [onCancel])
        var content = [
          h('h2', { id: titleId }, props.title || t('confirm.title')),
          h('p', null, props.body || t('confirm.body')),
        ]
        if (props.targetLabel !== undefined && props.targetLabel !== null) {
          content.push(h('p', null, t('confirm.target', { target: props.targetLabel })))
        }
        if (props.preview !== undefined && props.preview !== null) {
          content.push(h('span', { className: 'nb-label' }, t('confirm.content')))
          content.push(h('pre', { className: 'nb-modal-preview' }, props.preview))
        }
        content.push(h('div', { className: 'nb-modal-actions' },
          h('button', {
            type: 'button', className: 'nb-button nb-button-secondary', onClick: onCancel,
          }, t('confirm.cancel')),
          h('button', {
            type: 'button', ref: okRef, className: 'nb-button', onClick: props.onConfirm,
          }, props.confirmLabel || t('confirm.ok'))))
        var node = h('div', {
          className: 'nb-overlay',
          role: 'presentation',
          onMouseDown: function (event) {
            if (event.target === event.currentTarget) onCancel()
          },
        },
        h('div', { className: 'nb-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, content))
        if (typeof document === 'undefined' || !document.body) return null
        return createPortal(node, document.body)
      }

      function EntryCard(props) {
        var entry = props.entry
        var t = props.t
        var status = props.status
        var busy = !!(status && status.phase === 'sending')
        var note = entry.kind === 'annotation' && entry.annotation && typeof entry.annotation.note === 'string'
          ? entry.annotation.note.trim()
          : ''
        return h('article', { className: 'nb-entry', 'data-kind': entry.kind },
          h('div', { className: 'nb-entry-head' },
            h('span', { className: 'nb-entry-kind' },
              entry.kind === 'draft' ? t('entry.draft') : t('entry.annotation')),
            entry.kind === 'annotation' && entry.annotation
              ? h('span', { className: 'nb-entry-mode' }, t('mode.' + (entry.annotation.mode || 'ask')))
              : null,
            h('time', { className: 'nb-entry-time', dateTime: entry.updatedAt }, formatClock(entry.updatedAt))),
          h('div', { className: entry.kind === 'annotation' ? 'nb-entry-quote' : undefined },
            h('pre', { className: 'nb-entry-text' }, entry.text),
            note !== '' ? h('div', { className: 'nb-entry-note' }, t('entry.note', { note: note })) : null),
          h('div', { className: 'nb-entry-actions' },
            h('button', {
              type: 'button',
              className: 'nb-button',
              disabled: props.disabled || busy,
              onClick: props.onSend,
            }, busy ? t('send.sending') : t('send.label')),
            h('button', {
              type: 'button',
              className: 'nb-link',
              title: t('remove.hint'),
              disabled: props.disabled || busy,
              onClick: props.onRemove,
            }, t('remove.label')),
            status && status.message
              ? h('span', {
                className: 'nb-status',
                'data-tone': status.phase === 'error' ? 'error' : 'success',
                role: 'status',
              }, status.message)
              : null))
      }

      function SessionCard(props) {
        var group = props.group
        var t = props.t
        var row = group.row
        var bucket = activityBucket(row ? row.updatedAt : 0, props.now)
        var title = row ? (row.displayTitle || row.id) : t('session.unknown', { id: shortId(group.sessionId) })
        var bucketLabel = t('activity.' + bucket)
        var activityLabel = t('activity.label', { bucket: bucketLabel })
        return h('section', { className: 'nb-session', 'data-tone': bucket },
          h('header', { className: 'nb-session-head' },
            h('span', {
              className: 'nb-dot', 'data-tone': bucket, title: activityLabel, role: 'img', 'aria-label': activityLabel,
            }),
            h('h3', { className: 'nb-session-title', title: title }, title),
            row ? h('span', { className: 'nb-session-activity' }, bucketLabel) : null),
          group.entries.map(function (entry) {
            return h(EntryCard, {
              key: entry.id,
              entry: entry,
              t: t,
              status: props.statuses[entry.id] || null,
              disabled: !!props.bulkBusy,
              onSend: function () { props.onSend(entry) },
              onRemove: function () { props.onRemove(entry) },
            })
          }))
      }

      function BoardColumn(props) {
        var column = props.column
        var t = props.t
        var gitCounts = props.gitCounts || null
        var gitNumbers = gitCounts
          ? String(gitCounts.uncommitted) + '-' + String(gitCounts.unpushed)
          : ''
        return h('section', { className: 'nb-column', 'aria-label': column.title },
          h('header', { className: 'nb-column-head' },
            h('h2', { className: 'nb-column-title', title: column.path || column.title }, column.title),
            gitCounts
              ? h('button', {
                type: 'button',
                className: 'nb-git-link',
                title: t('git.linkTitle'),
                'aria-label': t('git.linkLabel', {
                  numbers: gitNumbers,
                  workspace: column.title,
                  uncommitted: String(gitCounts.uncommitted),
                  unpushed: String(gitCounts.unpushed),
                }),
                onClick: function () { props.onOpenGitBoard(column) },
              }, gitNumbers)
              : null,
            h('span', { className: 'nb-column-count' },
              t('board.columnCount', { count: String(column.sessions.length) }))),
          column.sessions.length === 0
            ? h('div', { className: 'nb-column-empty' }, t('board.columnEmpty'))
            : column.sessions.map(function (group) {
              return h(SessionCard, {
                key: group.sessionId,
                group: group,
                t: t,
                now: props.now,
                bulkBusy: props.bulkBusy,
                statuses: props.statuses,
                onSend: props.onSend,
                onRemove: props.onRemove,
              })
            }))
      }

      function BoardPage(props) {
        var t = props.t
        var layout = props.boardLayout
        var connection = props.boardConnection
        var store = props.boardStore
        var controller = props.boardController
        var sessions = props.boardSessions
        var workspaces = props.boardWorkspaces
        var state = useObservable(store)
        var sessionsSnap = useObservable(sessions.list)
        var workspacesSnap = useObservable(workspaces.list)
        var now = useNow(15000)
        var confirmState = React.useState(null)
        var confirm = confirmState[0]
        var setConfirm = confirmState[1]
        var bulkConfirmState = React.useState(null)
        var bulkConfirm = bulkConfirmState[0]
        var setBulkConfirm = bulkConfirmState[1]
        var bulkBusyState = React.useState(false)
        var bulkBusy = bulkBusyState[0]
        var setBulkBusy = bulkBusyState[1]
        var statusState = React.useState({})
        var statuses = statusState[0]
        var setStatuses = statusState[1]
        var inFlightRef = React.useRef(Object.create(null))
        var bulkRunRef = React.useRef(false)
        var info = peakInfo(now)
        var gitSnapshot = useWorkspaceGitRepositories(connection)
        var columns = React.useMemo(function () {
          return buildColumns(state.entries || [], workspacesSnap, sessionsSnap, t)
        }, [state.entries, workspacesSnap, sessionsSnap, t])
        var gitCountsByColumn = null
        if (gitSnapshot.ready && Array.isArray(gitSnapshot.repositories)) {
          gitCountsByColumn = Object.create(null)
          for (var gitColumnIndex = 0; gitColumnIndex < columns.length; gitColumnIndex += 1) {
            var gitColumn = columns[gitColumnIndex]
            if (!gitColumn.path) continue
            var gitColumnCounts = summarizeWorkspaceGitRepositories(
              gitSnapshot.repositories,
              gitColumn.path,
            )
            if (gitColumnCounts.uncommitted > 0 || gitColumnCounts.unpushed > 0) {
              gitCountsByColumn[gitColumn.key] = gitColumnCounts
            }
          }
        }

        function openWorkspaceGitBoard(column) {
          if (!column || !column.path) return
          try {
            window.dispatchEvent(new window.CustomEvent(LOCAL_GIT_BOARD_FILTER_EVENT, {
              detail: {
                workspacePath: column.path,
                workspaceTitle: column.title || '',
              },
            }))
          } catch (_error) { /* The board can still open without a preset filter. */ }
          try { layout.selectPanel(LOCAL_GIT_BOARD_PANEL_ID) } catch (_error) { /* panel service unavailable */ }
        }

        function sendEntry(entry, text) {
          if (inFlightRef.current[entry.id]) return Promise.resolve(false)
          inFlightRef.current[entry.id] = true
          setStatuses(function (prev) {
            var next = Object.assign({}, prev)
            next[entry.id] = { phase: 'sending', message: '' }
            return next
          })
          var targetObj = { kind: 'session', id: entry.sessionId }
          var targetLabel = labelForTarget(targetObj, sessionsSnap, workspacesSnap, t)
          return controller.sendToTarget(targetObj, text, entry).then(function () {
            delete inFlightRef.current[entry.id]
            controller.markSent(entry)
            setStatuses(function (prev) {
              var next = Object.assign({}, prev)
              next[entry.id] = { phase: 'sent', message: t('send.sentTo', { session: targetLabel }) }
              return next
            })
            return true
          }, function (error) {
            delete inFlightRef.current[entry.id]
            setStatuses(function (prev) {
              var next = Object.assign({}, prev)
              next[entry.id] = { phase: 'error', message: t('send.error', { message: errorText(error) }) }
              return next
            })
            return false
          })
        }

        function requestSend(entry) {
          if (bulkBusy || bulkRunRef.current) return
          var text = composeSendText(entry, t)
          if (!text) return
          var targetLabel = labelForTarget({ kind: 'session', id: entry.sessionId }, sessionsSnap, workspacesSnap, t)
          var status = peakInfo(Date.now())
          if (status.peak) {
            setConfirm({ entry: entry, text: text, targetLabel: targetLabel })
          } else {
            sendEntry(entry, text)
          }
        }

        function removeEntry(entry) {
          if (bulkBusy || bulkRunRef.current || inFlightRef.current[entry.id]) return
          controller.removeEntry(entry)
        }

        function requestBulkSend(list) {
          if (bulkBusy || bulkRunRef.current) return
          if (Object.keys(inFlightRef.current).length > 0) return
          var queue = []
          for (var i = 0; i < list.length; i++) {
            if (composeSendText(list[i], t)) queue.push(list[i])
          }
          if (queue.length === 0) return
          setBulkConfirm({ entries: queue, count: queue.length })
        }

        function sendAll(entries) {
          if (entries.length === 0) return Promise.resolve()
          if (bulkRunRef.current) return Promise.resolve()
          bulkRunRef.current = true
          setBulkBusy(true)
          var index = 0
          function next() {
            if (index >= entries.length) return Promise.resolve()
            var entry = entries[index++]
            var text = composeSendText(entry, t)
            if (!text) return Promise.resolve().then(next)
            return sendEntry(entry, text).then(function () { return next() })
          }
          return next().then(function () {
            bulkRunRef.current = false
            setBulkBusy(false)
          }, function () {
            bulkRunRef.current = false
            setBulkBusy(false)
          })
        }

        return h('div', { className: 'nb-page' },
          h('div', { className: 'nb-scroll' },
            h('div', { className: 'nb-content' },
              h('header', { className: 'nb-header', 'data-window-drag': '' },
                h('button', {
                  type: 'button',
                  className: 'nb-back',
                  onClick: function () { layout.selectPanel(null) },
                }, h(ChevronLeftIcon, { size: 14 }), h('span', null, t('back'))),
                h('h1', { className: 'nb-title', title: t('page.description') }, t('panel.title'))),
              h('div', { className: 'nb-bar' },
                h('span', {
                  className: 'nb-peak-badge',
                  'data-peak': String(info.peak),
                  title: t('peak.rule') + ' · ' + t('peak.beijingTime', { date: info.date, time: info.clock }),
                }, info.peak ? t('peak.title') : t('offpeak.title')),
                h('span', { className: 'nb-sync', title: t('storage.hint') }, syncLabel(state, t)),
                state.entries && state.entries.length > 0
                  ? h('button', {
                    type: 'button',
                    className: 'nb-button nb-bulk-button',
                    disabled: bulkBusy,
                    onClick: function () { requestBulkSend(state.entries) },
                  }, bulkBusy ? t('send.sending') : t('bulk.button', { count: String(state.entries.length) }))
                  : null),
              columns.length === 0
                ? h('div', { className: 'nb-empty' }, t('board.noWorkspaces'))
                : h('div', { className: 'nb-columns' }, columns.map(function (column) {
                  return h(BoardColumn, {
                    key: column.key,
                    column: column,
                    t: t,
                    now: now,
                    bulkBusy: bulkBusy,
                    statuses: statuses,
                    gitCounts: gitCountsByColumn ? gitCountsByColumn[column.key] : null,
                    onOpenGitBoard: openWorkspaceGitBoard,
                    onSend: requestSend,
                    onRemove: removeEntry,
                  })
                })),
            )),
          confirm
            ? h(PeakConfirmDialog, {
              t: t,
              targetLabel: confirm.targetLabel,
              preview: previewText(confirm.text, 220),
              onCancel: function () { setConfirm(null) },
              onConfirm: function () {
                var pending = confirm
                setConfirm(null)
                sendEntry(pending.entry, pending.text)
              },
            })
            : null,
          bulkConfirm
            ? h(PeakConfirmDialog, {
              t: t,
              title: t('bulk.title'),
              body: t('bulk.body', { count: String(bulkConfirm.count) }) + (info.peak ? ' ' + t('bulk.peak') : ''),
              confirmLabel: t('bulk.ok'),
              onCancel: function () { setBulkConfirm(null) },
              onConfirm: function () {
                var pending = bulkConfirm
                setBulkConfirm(null)
                sendAll(pending.entries)
              },
            })
            : null)
      }

      function DockEntry(props) {
        var entry = props.entry
        var t = props.t
        var status = props.status
        var busy = !!(status && status.phase === 'sending')
        var note = entry.kind === 'annotation' && entry.annotation && typeof entry.annotation.note === 'string'
          ? entry.annotation.note.trim()
          : ''
        return h('article', { className: 'nb-dock-entry', 'data-kind': entry.kind },
          h('div', { className: 'nb-entry-head' },
            h('span', { className: 'nb-entry-kind' },
              entry.kind === 'draft' ? t('entry.draft') : t('entry.annotation')),
            entry.kind === 'annotation' && entry.annotation
              ? h('span', { className: 'nb-entry-mode' }, t('mode.' + (entry.annotation.mode || 'ask')))
              : null,
            h('time', { className: 'nb-entry-time', dateTime: entry.updatedAt }, formatClock(entry.updatedAt))),
          h('pre', { className: 'nb-dock-text' }, entry.text),
          note !== '' ? h('div', { className: 'nb-entry-note' }, t('entry.note', { note: note })) : null,
          h('div', { className: 'nb-entry-actions' },
            h('button', {
              type: 'button',
              className: 'nb-button',
              disabled: props.disabled || busy,
              onClick: props.onSend,
            }, busy ? t('send.sending') : t('send.label')),
            h('button', {
              type: 'button',
              className: 'nb-link',
              title: t('remove.hint'),
              disabled: props.disabled || busy,
              onClick: props.onRemove,
            }, t('remove.label')),
            status && status.message
              ? h('span', {
                className: 'nb-status',
                'data-tone': status.phase === 'error' ? 'error' : 'success',
                role: 'status',
              }, status.message)
              : null))
      }

      function SessionDock(props) {
        var t = props.t
        var sessionId = props.sessionId
        var store = props.boardStore
        var controller = props.boardController
        var sessionsSnap = useObservable(props.boardSessions.list)
        var workspacesSnap = useObservable(props.boardWorkspaces.list)
        var state = useObservable(store)
        var now = useNow(30000)
        var openState = React.useState(false)
        var open = openState[0]
        var setOpen = openState[1]
        var buttonRef = React.useRef(null)
        var popoverRef = React.useRef(null)
        var popoverState = React.useState(null)
        var popover = popoverState[0]
        var setPopover = popoverState[1]
        var confirmState = React.useState(null)
        var confirm = confirmState[0]
        var setConfirm = confirmState[1]
        var bulkConfirmState = React.useState(null)
        var bulkConfirm = bulkConfirmState[0]
        var setBulkConfirm = bulkConfirmState[1]
        var bulkBusyState = React.useState(false)
        var bulkBusy = bulkBusyState[0]
        var setBulkBusy = bulkBusyState[1]
        var statusState = React.useState({})
        var statuses = statusState[0]
        var setStatuses = statusState[1]
        var inFlightRef = React.useRef(Object.create(null))
        var bulkRunRef = React.useRef(false)
        var entries = React.useMemo(function () {
          var list = []
          var all = state.entries || []
          for (var i = 0; i < all.length; i++) {
            if (all[i].sessionId === sessionId) list.push(all[i])
          }
          list.sort(compareEntries)
          return list
        }, [state.entries, sessionId])

        function measurePopover() {
          var element = buttonRef.current
          if (!element || typeof window === 'undefined') return null
          var rect = element.getBoundingClientRect()
          var viewportWidth = window.innerWidth || 1024
          var viewportHeight = window.innerHeight || 768
          return {
            right: Math.max(8, viewportWidth - rect.right),
            bottom: Math.max(8, viewportHeight - rect.top + 8),
            width: Math.min(380, Math.max(260, viewportWidth - 24)),
            maxHeight: Math.max(180, Math.min(520, rect.top - 16)),
          }
        }

        function togglePanel() {
          if (open) {
            setOpen(false)
            return
          }
          var placement = measurePopover()
          if (!placement) return
          setPopover(placement)
          setOpen(true)
        }

        function closePanel() { setOpen(false) }

        React.useEffect(function () {
          if (entries.length === 0) setOpen(false)
        }, [entries.length])

        React.useEffect(function () {
          if (!open) return
          function onMouseDown(event) {
            if (confirm !== null || bulkConfirm !== null) return
            var button = buttonRef.current
            var panel = popoverRef.current
            if (event.target && button && button.contains(event.target)) return
            if (event.target && panel && panel.contains(event.target)) return
            setOpen(false)
          }
          function onKeyDown(event) {
            if (event.key === 'Escape' && confirm === null && bulkConfirm === null) setOpen(false)
          }
          document.addEventListener('mousedown', onMouseDown)
          document.addEventListener('keydown', onKeyDown)
          return function () {
            document.removeEventListener('mousedown', onMouseDown)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [open, confirm, bulkConfirm])

        React.useEffect(function () {
          if (!open) return
          function reposition() {
            if (!buttonRef.current) return
            var placement = measurePopover()
            if (placement) setPopover(placement)
          }
          window.addEventListener('resize', reposition)
          window.addEventListener('scroll', reposition, true)
          return function () {
            window.removeEventListener('resize', reposition)
            window.removeEventListener('scroll', reposition, true)
          }
        }, [open])

        if (entries.length === 0) return null

        var info = peakInfo(now)

        function sendEntry(entry, text) {
          if (inFlightRef.current[entry.id]) return Promise.resolve(false)
          inFlightRef.current[entry.id] = true
          setStatuses(function (prev) {
            var next = Object.assign({}, prev)
            next[entry.id] = { phase: 'sending', message: '' }
            return next
          })
          var targetObj = { kind: 'session', id: entry.sessionId }
          var targetLabel = labelForTarget(targetObj, sessionsSnap, workspacesSnap, t)
          return controller.sendToTarget(targetObj, text, entry).then(function () {
            delete inFlightRef.current[entry.id]
            controller.markSent(entry)
            setStatuses(function (prev) {
              var next = Object.assign({}, prev)
              next[entry.id] = { phase: 'sent', message: t('send.sentTo', { session: targetLabel }) }
              return next
            })
            return true
          }, function (error) {
            delete inFlightRef.current[entry.id]
            setStatuses(function (prev) {
              var next = Object.assign({}, prev)
              next[entry.id] = { phase: 'error', message: t('send.error', { message: errorText(error) }) }
              return next
            })
            return false
          })
        }

        function requestSend(entry) {
          if (bulkBusy || bulkRunRef.current) return
          var text = composeSendText(entry, t)
          if (!text) return
          var targetLabel = labelForTarget({ kind: 'session', id: entry.sessionId }, sessionsSnap, workspacesSnap, t)
          var status = peakInfo(Date.now())
          if (status.peak) {
            setConfirm({ entry: entry, text: text, targetLabel: targetLabel })
          } else {
            sendEntry(entry, text)
          }
        }

        function removeEntry(entry) {
          if (bulkBusy || bulkRunRef.current || inFlightRef.current[entry.id]) return
          controller.removeEntry(entry)
        }

        function requestBulkSend(list) {
          if (bulkBusy || bulkRunRef.current) return
          if (Object.keys(inFlightRef.current).length > 0) return
          var queue = []
          for (var i = 0; i < list.length; i++) {
            if (composeSendText(list[i], t)) queue.push(list[i])
          }
          if (queue.length === 0) return
          setBulkConfirm({ entries: queue, count: queue.length })
        }

        function sendAll(list) {
          if (list.length === 0) return Promise.resolve()
          if (bulkRunRef.current) return Promise.resolve()
          bulkRunRef.current = true
          setBulkBusy(true)
          var index = 0
          function next() {
            if (index >= list.length) return Promise.resolve()
            var entry = list[index++]
            var text = composeSendText(entry, t)
            if (!text) return Promise.resolve().then(next)
            return sendEntry(entry, text).then(function () { return next() })
          }
          return next().then(function () {
            bulkRunRef.current = false
            setBulkBusy(false)
          }, function () {
            bulkRunRef.current = false
            setBulkBusy(false)
          })
        }

        var popoverNode = open && popover
          ? createPortal(
            h('section', {
              ref: popoverRef,
              className: 'nb-dock nb-save-popover',
              role: 'dialog',
              'aria-label': t('dock.title'),
              style: {
                position: 'fixed',
                right: popover.right,
                bottom: popover.bottom,
                width: popover.width,
                maxHeight: popover.maxHeight,
              },
            },
            h('div', { className: 'nb-dock-head' },
              h('span', { className: 'nb-dock-title' }, t('dock.title')),
              h('span', {
                className: 'nb-peak-badge',
                'data-peak': String(info.peak),
                title: t('peak.rule'),
              }, info.peak ? t('peak.title') : t('offpeak.title')),
              h('div', { className: 'nb-dock-actions' },
                bulkBusy
                  ? h('span', { className: 'nb-label' }, t('send.sending'))
                  : h('button', {
                    type: 'button',
                    className: 'nb-button',
                    onClick: function () { requestBulkSend(entries) },
                  }, t('bulk.button', { count: String(entries.length) })),
                h('button', {
                  type: 'button',
                  className: 'nb-link',
                  onClick: closePanel,
                }, t('dock.close')))),
            h('div', { className: 'nb-dock-body' },
              entries.map(function (entry) {
                return h(DockEntry, {
                  key: entry.id,
                  entry: entry,
                  t: t,
                  status: statuses[entry.id] || null,
                  disabled: bulkBusy,
                  onSend: function () { requestSend(entry) },
                  onRemove: function () { removeEntry(entry) },
                })
              }))),
            document.body)
          : null

        return h(React.Fragment, null,
          h('button', {
            type: 'button',
            ref: buttonRef,
            className: 'nb-save-trigger',
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            title: t('dock.title') + ' · ' + (info.peak ? t('peak.title') : t('offpeak.title')),
            onClick: togglePanel,
          },
          h('span', { className: 'nb-save-dot', 'data-peak': String(info.peak), 'aria-hidden': 'true' }),
          h('span', { className: 'nb-save-trigger-label' }, t('dock.trigger', { count: String(entries.length) }))),
          popoverNode,
          confirm
            ? h(PeakConfirmDialog, {
              t: t,
              targetLabel: confirm.targetLabel,
              preview: previewText(confirm.text, 180),
              onCancel: function () { setConfirm(null) },
              onConfirm: function () {
                var pending = confirm
                setConfirm(null)
                sendEntry(pending.entry, pending.text)
              },
            })
            : null,
          bulkConfirm
            ? h(PeakConfirmDialog, {
              t: t,
              title: t('bulk.title'),
              body: t('bulk.body', { count: String(bulkConfirm.count) }) + (info.peak ? ' ' + t('bulk.peak') : ''),
              confirmLabel: t('bulk.ok'),
              onCancel: function () { setBulkConfirm(null) },
              onConfirm: function () {
                var pending = bulkConfirm
                setBulkConfirm(null)
                sendAll(pending.entries)
              },
            })
            : null)
      }

      return {
        inject: ['slots', 'locale', 'layout', 'sessions', 'workspaces', 'connection', 'conversation'],
        apply: function (ctx) {
          var t = ctx.locale.bind(NS)
          var layout = ctx.layout
          var sessions = ctx.sessions
          var workspaces = ctx.workspaces
          var controller = createBoardController({ connection: ctx.connection, sessions: sessions, conversation: ctx.conversation })

          ctx.effect(function () {
            return ctx.locale.register(NS, { zh: zh, en: en })
          }, 'session-board: dictionaries')

          ctx.effect(function () {
            var element = document.createElement('style')
            element.setAttribute('data-session-board-style', '')
            element.textContent = CSS
            document.head.appendChild(element)
            return function () {
              if (element.parentNode) element.parentNode.removeChild(element)
            }
          }, 'session-board: styles')

          ctx.effect(function () {
            controller.start()
            return function () { controller.stop() }
          }, 'session-board: sync')

          ctx.effect(function () {
            return function () {
              try {
                if (layout && layout.panelInfo
                  && layout.panelInfo.getSnapshot().activePanelId === PANEL_ID) {
                  layout.selectPanel(null)
                }
              } catch (_error) { /* panel service already disposed */ }
            }
          }, 'session-board: leave panel')

          ctx.slots.inject('main', function () {
            return ctx.slots.register({
              name: 'main',
              key: PANEL_ID,
              locale: NS,
              inject: function () {
                return {
                  boardStore: controller.store,
                  boardController: controller,
                  boardSessions: sessions,
                  boardWorkspaces: workspaces,
                  boardLayout: layout,
                  boardConnection: ctx.connection,
                }
              },
            }, BoardPage)
          })

          ctx.slots.inject('sidebar.panellist', function () {
            return ctx.slots.register({
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 31,
              locale: NS,
              label: function () { return t('panel.title') },
            }, BoardIcon)
          })

          ctx.slots.inject('conversation.input.right', function () {
            return ctx.slots.register({
              name: 'conversation.input.right',
              id: 'session-board',
              order: 20,
              locale: NS,
              inject: function () {
                return {
                  boardStore: controller.store,
                  boardController: controller,
                  boardSessions: sessions,
                  boardWorkspaces: workspaces,
                }
              },
            }, SessionDock)
          })
        },
      }
    },
  })
})()
