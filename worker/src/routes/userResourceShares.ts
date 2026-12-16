import type { Env } from '../config/env'
import { getUser, invalidJsonBodyResponse, jsonResponse, parseJson } from './utils'
import { withD1Retry } from '../utils/db'
import { escapeLike } from '../utils/escapeLike'
import { prepareAuditLogInsert } from '../services/audit'

type ResourceType = 'files' | 'texts'

const MAX_RECIPIENTS_PER_REQUEST = 50
const MAX_SEARCH_LENGTH = 64

function parseResourceType(value: string): ResourceType | null {
  return value === 'files' || value === 'texts' ? value : null
}

function getShareTable(resourceType: ResourceType): 'file_user_shares' | 'text_user_shares' {
  return resourceType === 'files' ? 'file_user_shares' : 'text_user_shares'
}

function getResourceTable(resourceType: ResourceType): 'files' | 'texts' {
  return resourceType
}

function getResourceKey(resourceType: ResourceType): 'file_id' | 'text_id' {
  return resourceType === 'files' ? 'file_id' : 'text_id'
}

function getResourceLabel(resourceType: ResourceType): '文件' | '文本' {
  return resourceType === 'files' ? '文件' : '文本'
}

async function loadOwnedResource(
  request: Request,
  env: Env,
  resourceTypeValue: string,
  resourceId: string,
  { allowUnavailable = false }: { allowUnavailable?: boolean } = {}
): Promise<
  | { response: Response }
  | { resourceType: ResourceType; resource: Record<string, unknown>; ownerId: string }
> {
  const user = getUser(request)
  if (!user) return { response: jsonResponse({ error: '未授权' }, 401) }

  const resourceType = parseResourceType(resourceTypeValue)
  if (!resourceType) return { response: jsonResponse({ error: '资源类型无效' }, 400) }
  if (!resourceId.trim()) return { response: jsonResponse({ error: '资源 ID 不能为空' }, 400) }

  const resourceTable = getResourceTable(resourceType)
  const resource = await withD1Retry(env.DB)
    .prepare(
      resourceType === 'files'
        ? `SELECT r.id, r.owner_id, r.upload_status, r.deleted_at, r.expires_at, u.status AS owner_status
           FROM ${resourceTable} r LEFT JOIN users u ON u.id = r.owner_id WHERE r.id = ? LIMIT 1`
        : `SELECT r.id, r.owner_id, r.deleted_at, u.status AS owner_status
           FROM ${resourceTable} r LEFT JOIN users u ON u.id = r.owner_id WHERE r.id = ? LIMIT 1`
    )
    .bind(resourceId)
    .first<Record<string, unknown>>()

  if (!resource)
    return { response: jsonResponse({ error: `${getResourceLabel(resourceType)}不存在` }, 404) }
  if (String(resource.owner_id) !== user.id) {
    return { response: jsonResponse({ error: '无权限' }, 403) }
  }
  if (resource.owner_status !== 'active') {
    return { response: jsonResponse({ error: `${getResourceLabel(resourceType)}不可用` }, 404) }
  }

  if (!allowUnavailable && resourceType === 'files') {
    if (resource.upload_status !== 'completed' || resource.deleted_at) {
      return { response: jsonResponse({ error: '文件不可用' }, 404) }
    }
    const expiresAt = new Date(String(resource.expires_at ?? '')).getTime()
    if (!Number.isFinite(expiresAt)) {
      return { response: jsonResponse({ error: '文件过期时间无效' }, 500) }
    }
    if (Date.now() > expiresAt) {
      return { response: jsonResponse({ error: '文件已过期' }, 410) }
    }
  } else if (!allowUnavailable && resource.deleted_at) {
    return { response: jsonResponse({ error: '文本不可用' }, 404) }
  }

  return { resourceType, resource, ownerId: user.id }
}

/**
 * 按用户名搜索可被授权的系统账号。
 *
 * @route GET /api/share-recipients
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @returns JSON 响应，包含最多 20 个有效账号的 ID 和用户名
 *
 * @example
 * // 查询参数 q 至少输入 2 个字符
 * // 成功响应 (200)
 * { "recipients": [{ "id": "user-id", "username": "alice" }] }
 *
 * // 未授权 (401)
 * { "error": "未授权" }
 *
 * // 搜索词过长 (400)
 * { "error": "搜索内容过长" }
 */
export async function searchShareRecipients(request: Request, env: Env): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const q = String(new URL(request.url).searchParams.get('q') ?? '').trim()
  if (q.length > MAX_SEARCH_LENGTH) return jsonResponse({ error: '搜索内容过长' }, 400)
  if (q.length < 2) return jsonResponse({ recipients: [] })

  const pattern = `%${escapeLike(q)}%`
  const rows = await withD1Retry(env.DB)
    .prepare(
      `SELECT id, username FROM users
       WHERE status = 'active' AND id <> ? AND username COLLATE NOCASE LIKE ? ESCAPE '\\'
       ORDER BY username COLLATE NOCASE ASC LIMIT 20`
    )
    .bind(user.id, pattern)
    .all()

  return jsonResponse({
    recipients: (rows.results || []).map((row) => ({
      id: String((row as Record<string, unknown>).id),
      username: String((row as Record<string, unknown>).username),
    })),
  })
}

/**
 * 获取文件或文本的账号授权名单。
 *
 * @route GET /api/user-shares/:resourceType/:resourceId
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @param resourceType - 资源类型，files 或 texts
 * @param resourceId - 资源 ID
 * @returns JSON 响应，包含接收者 ID、用户名和授权时间
 *
 * @example
 * // 成功响应 (200)
 * { "recipients": [{ "id": "user-id", "username": "alice", "created_at": "2026-12-16T00:00:00.000Z" }] }
 *
 * // 未授权 (401)
 * { "error": "未授权" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 *
 * // 资源不存在或不可用 (404)
 * { "error": "资源不存在" }
 */
export async function listUserShares(
  request: Request,
  env: Env,
  resourceType: string,
  resourceId: string
): Promise<Response> {
  const auth = await loadOwnedResource(request, env, resourceType, resourceId, {
    allowUnavailable: true,
  })
  if ('response' in auth) return auth.response

  const resourceKey = getResourceKey(auth.resourceType)
  const rows = await withD1Retry(env.DB)
    .prepare(
      `SELECT s.recipient_id AS id, u.username, s.created_at
       FROM ${getShareTable(auth.resourceType)} s
       JOIN users u ON u.id = s.recipient_id
       WHERE s.${resourceKey} = ? AND s.owner_id = ?
       ORDER BY u.username COLLATE NOCASE ASC`
    )
    .bind(resourceId, auth.ownerId)
    .all()

  return jsonResponse({ recipients: rows.results || [] })
}

/**
 * 一次给文件或文本添加多个系统账号授权。
 *
 * @route POST /api/user-shares/:resourceType/:resourceId
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @param resourceType - 资源类型，files 或 texts
 * @param resourceId - 资源 ID
 * @returns JSON 响应，包含当前接收者名单
 *
 * @example
 * // 请求体
 * { "recipient_ids": ["user-id-1", "user-id-2"] }
 *
 * // 成功响应 (200)
 * { "success": true, "recipients": [{ "id": "user-id-1", "username": "alice", "created_at": "2026-12-16T00:00:00.000Z" }] }
 *
 * // 请求无效或账号不可用 (400)
 * { "error": "接收账号无效或不可用" }
 *
 * // 未授权 (401)
 * { "error": "未授权" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 *
 * // 资源不存在或不可用 (404)
 * { "error": "资源不存在" }
 *
 * // 文件过期 (410)
 * { "error": "文件已过期" }
 */
export async function addUserShares(
  request: Request,
  env: Env,
  resourceType: string,
  resourceId: string
): Promise<Response> {
  const auth = await loadOwnedResource(request, env, resourceType, resourceId)
  if ('response' in auth) return auth.response

  let body: { recipient_ids?: unknown }
  try {
    body = await parseJson(request)
  } catch (error) {
    return invalidJsonBodyResponse(error)
  }

  if (!Array.isArray(body.recipient_ids) || body.recipient_ids.length < 1) {
    return jsonResponse({ error: '请选择接收账号' }, 400)
  }
  if (body.recipient_ids.length > MAX_RECIPIENTS_PER_REQUEST) {
    return jsonResponse({ error: `每次最多分享给 ${MAX_RECIPIENTS_PER_REQUEST} 个账号` }, 400)
  }

  const recipientIds = Array.from(
    new Set(body.recipient_ids.map((value) => (typeof value === 'string' ? value.trim() : '')))
  )
  if (
    recipientIds.some((id) => !id || id.length > 128 || id === auth.ownerId) ||
    recipientIds.length !== body.recipient_ids.length
  ) {
    return jsonResponse({ error: '接收账号无效或不可用' }, 400)
  }

  const placeholders = recipientIds.map(() => '?').join(', ')
  const activeRecipients = await withD1Retry(env.DB)
    .prepare(`SELECT id FROM users WHERE status = 'active' AND id IN (${placeholders})`)
    .bind(...recipientIds)
    .all()
  const activeIds = new Set(
    (activeRecipients.results || []).map((row) => String((row as Record<string, unknown>).id))
  )
  if (recipientIds.some((id) => !activeIds.has(id))) {
    return jsonResponse({ error: '接收账号无效或不可用' }, 400)
  }

  const resourceKey = getResourceKey(auth.resourceType)
  const table = getShareTable(auth.resourceType)
  const now = new Date().toISOString()
  const db = withD1Retry(env.DB)
  const statements = recipientIds.map((recipientId) =>
    db
      .prepare(
        `INSERT INTO ${table} (id, ${resourceKey}, owner_id, recipient_id, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (${resourceKey}, recipient_id) DO NOTHING`
      )
      .bind(crypto.randomUUID(), resourceId, auth.ownerId, recipientId, now)
  )
  statements.push(
    prepareAuditLogInsert(
      env.DB,
      {
        actorUserId: auth.ownerId,
        action: auth.resourceType === 'files' ? 'FILE_USER_SHARE_ADD' : 'TEXT_USER_SHARE_ADD',
        targetType: auth.resourceType === 'files' ? 'file' : 'text',
        targetId: resourceId,
        metadata: { recipient_ids: recipientIds },
      },
      now
    )
  )
  await db.batch(statements)

  const response = await listUserShares(request, env, auth.resourceType, resourceId)
  const payload = (await response.json()) as { recipients?: unknown[] }
  return jsonResponse({ success: true, recipients: payload.recipients || [] })
}

/**
 * 撤销单个接收账号的文件或文本授权。
 *
 * @route DELETE /api/user-shares/:resourceType/:resourceId/:recipientId
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @param resourceType - 资源类型，files 或 texts
 * @param resourceId - 资源 ID
 * @param recipientId - 接收账号 ID
 * @returns JSON 响应，指示授权是否被撤销
 *
 * @example
 * // 成功响应 (200)
 * { "success": true, "revoked": true }
 *
 * // 未授权 (401)
 * { "error": "未授权" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 *
 * // 资源不存在或不可用 (404)
 * { "error": "资源不存在" }
 */
export async function revokeUserShare(
  request: Request,
  env: Env,
  resourceType: string,
  resourceId: string,
  recipientId: string
): Promise<Response> {
  const auth = await loadOwnedResource(request, env, resourceType, resourceId, {
    allowUnavailable: true,
  })
  if ('response' in auth) return auth.response
  if (!recipientId.trim()) return jsonResponse({ error: '接收账号 ID 不能为空' }, 400)

  const resourceKey = getResourceKey(auth.resourceType)
  const table = getShareTable(auth.resourceType)
  const now = new Date().toISOString()
  const db = withD1Retry(env.DB)
  const [result] = await db.batch([
    db
      .prepare(
        `DELETE FROM ${table} WHERE ${resourceKey} = ? AND owner_id = ? AND recipient_id = ?`
      )
      .bind(resourceId, auth.ownerId, recipientId),
    prepareAuditLogInsert(
      env.DB,
      {
        actorUserId: auth.ownerId,
        action: auth.resourceType === 'files' ? 'FILE_USER_SHARE_REVOKE' : 'TEXT_USER_SHARE_REVOKE',
        targetType: auth.resourceType === 'files' ? 'file' : 'text',
        targetId: resourceId,
        metadata: { recipient_id: recipientId },
      },
      now
    ),
  ])

  return jsonResponse({ success: true, revoked: Number(result?.meta?.changes || 0) > 0 })
}
