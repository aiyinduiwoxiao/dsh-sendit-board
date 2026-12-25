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

/**
 * Host half of the Session board bundle.
 *
 * Owns the `notes_board` storage domain and the authenticated `/notes-board`
 * RPC channel the browser half calls. Every accepted annotation or composer
 * draft is stored as one durable record in the default JSON backend:
 * `~/.dsh/storages/notes_board.json`.
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

/** Absolute Connection RPC channel prefix shared with the browser half. */
const CHANNEL = '/notes-board'

/** Upper bounds that keep a malformed browser request from bloating the storage unit. */
const LIMITS = {
  batch: 200,
  id: 900,
  sessionId: 512,
  text: 200000,
  note: 100000,
  order: 1000000,
}

/** One annotation saved by dsh-annotation's pending store, minus its DOM-only `range`. */
const annotationSchema = z.object({
  id: z.string().min(1).max(256),
  text: z.string().min(1).max(LIMITS.text),
  note: z.string().max(LIMITS.note).default(''),
  mode: z.enum(['ask', 'ok', 'yes']).default('ask'),
  sourceUrl: z.string().max(4096).optional(),
  sourcePath: z.string().max(4096).optional(),
  seqKey: z.string().max(2048).optional(),
  rowHead: z.string().max(8192).optional(),
  textOffset: z.number().optional(),
  ctxBefore: z.string().max(20000).optional(),
  ctxAfter: z.string().max(20000).optional(),
  context: z.object({ block: z.string().max(300000) }).catchall(z.unknown()).nullable().optional(),
})

/** Durable shape of one notes_board record. */
const entryRecordSchema = z.object({
  id: z.string().min(1).max(LIMITS.id),
  kind: z.enum(['draft', 'annotation']),
  sessionId: z.string().min(1).max(LIMITS.sessionId),
  text: z.string().min(1).max(LIMITS.text),
  order: z.number().int().nonnegative().max(LIMITS.order),
  annotation: annotationSchema.nullable(),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
}).strict()

/** Client-supplied record; timestamps are owned by the Host. */
const entryInputSchema = z.object({
  id: z.string().min(1).max(LIMITS.id),
  kind: z.enum(['draft', 'annotation']),
  sessionId: z.string().min(1).max(LIMITS.sessionId),
  text: z.string().min(1).max(LIMITS.text),
  order: z.number().int().nonnegative().max(LIMITS.order),
  annotation: annotationSchema.nullable().optional(),
}).strict().superRefine((entry, context) => {
  if (entry.kind === 'draft') {
    if (entry.annotation != null) {
      context.addIssue({ code: 'custom', path: ['annotation'], message: 'A draft entry carries no annotation' })
    }
    if (entry.id !== `draft:${entry.sessionId}`) {
      context.addIssue({ code: 'custom', path: ['id'], message: 'A draft id must be "draft:<sessionId>"' })
    }
    return
  }
  const annotation = entry.annotation
  if (annotation == null) {
    context.addIssue({ code: 'custom', path: ['annotation'], message: 'An annotation entry requires its annotation' })
    return
  }
  if (annotation.text !== entry.text) {
    context.addIssue({ code: 'custom', path: ['text'], message: 'An annotation text must equal its annotation text' })
  }
  if (entry.id !== `annotation:${entry.sessionId}:${annotation.id}`) {
    context.addIssue({
      code: 'custom',
      path: ['id'],
      message: 'An annotation id must be "annotation:<sessionId>:<annotation.id>"',
    })
  }
})

const upsertPayloadSchema = z.object({
  entries: z.array(entryInputSchema).min(1).max(LIMITS.batch),
}).strict()

/** Ids requested for removal after a send or after their browser source is cleared. */
const deletePayloadSchema = z.object({
  ids: z.array(z.string().min(1).max(LIMITS.id)).min(1).max(LIMITS.batch),
}).strict()

/** The notes_board domain: one `entries` table keyed by the entry id. */
export const notesBoardDomain = defineDomain({
  name: 'notes_board',
  version: 1,
  tables: { entries: domainTable(entryRecordSchema) },
})

/**
 * Build a structured Connection RPC failure.
 * @param code - stable failure code.
 * @param message - human-readable reason.
 * @returns handler failure result.
 */
function failure(code, message) {
  return { ok: false, error: { code, message, details: {} } }
}

/**
 * Describe the first validation problem without echoing the whole payload.
 * @param error - zod validation error.
 * @returns bounded issue summary.
 */
function issueSummary(error) {
  const text = error.issues
    .slice(0, 4)
    .map(issue => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)
    .join('; ')
  return text.length > 600 ? `${text.slice(0, 600)}…` : text
}

/**
 * Compare the content fields of a stored entry with an incoming record.
 * Timestamps are excluded so an unchanged entry is not rewritten.
 * @param stored - existing durable record.
 * @param incoming - validated content record.
 * @returns whether the one-line JSON content is identical.
 */
function sameContent(stored, incoming) {
  return JSON.stringify([
    stored.kind, stored.sessionId, stored.text, stored.order, stored.annotation ?? null,
  ]) === JSON.stringify([
    incoming.kind, incoming.sessionId, incoming.text, incoming.order, incoming.annotation ?? null,
  ])
}

/**
 * Host plugin entry.
 * @param ctx - Host plugin context carrying `connection` and `storageDomain`.
 */
export function apply(ctx) {
  const domainReady = ctx.storageDomain.open(notesBoardDomain)

  ctx.effect(async () => {
    const domain = await domainReady
    return () => domain.close()
  }, 'session-board: notes_board domain')

  const handle = async (endpoint, payload) => {
    try {
      const domain = await domainReady
      const table = domain.table('entries')
      if (endpoint === 'list') {
        return { ok: true, value: { entries: [...table.entries()].map(([, entry]) => entry) } }
      }
      if (endpoint === 'upsert') {
        const parsed = upsertPayloadSchema.safeParse(payload)
        if (!parsed.success) {
          return failure('notes-board/invalid-request', issueSummary(parsed.error))
        }
        const saved = []
        for (const input of parsed.data.entries) {
          const incoming = {
            id: input.id,
            kind: input.kind,
            sessionId: input.sessionId,
            text: input.text,
            order: input.order,
            annotation: input.annotation ?? null,
          }
          const existing = table.get(input.id)
          if (existing !== undefined && sameContent(existing, incoming)) {
            saved.push(existing)
            continue
          }
          const now = new Date().toISOString()
          const record = {
            ...incoming,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          }
          await table.put(input.id, record)
          saved.push(record)
        }
        return { ok: true, value: { entries: saved } }
      }
      if (endpoint === 'delete') {
        const parsed = deletePayloadSchema.safeParse(payload)
        if (!parsed.success) {
          return failure('notes-board/invalid-request', issueSummary(parsed.error))
        }
        const removed = []
        for (const id of parsed.data.ids) {
          if (await table.delete(id)) removed.push(id)
        }
        return { ok: true, value: { removed } }
      }
      return failure('notes-board/unknown-endpoint', `unknown notes-board endpoint: ${String(endpoint)}`)
    } catch (error) {
      return failure('notes-board/unavailable', error instanceof Error ? error.message : String(error))
    }
  }

  ctx.effect(() => {
    const dispose = ctx.connection.rpc.handle(CHANNEL, handle)
    return () => dispose()
  }, 'session-board: notes-board RPC channel')
}

/**
 * Required Host services. `webServer` is declared so Connection's channel
 * registration can resolve it from this plugin context on every kernel.
 */
export const inject = ['connection', 'storageDomain', 'webServer']
