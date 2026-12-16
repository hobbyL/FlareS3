import { withD1Retry } from '../utils/db'
import { claimFileDeletion, prepareClaimedFileCleanup } from '../services/fileDeletion'
import type { Env } from '../config/env'
import { getTotalStorage } from '../config/env'
import {
  invalidJsonBodyResponse,
  jsonResponse,
  getUser,
  calcPresignedDownloadUrlTtlSeconds,
  redirect,
  parseJson,
} from './utils'
import {
  checkObjectExists,
  generateDownloadUrl,
  generatePreviewUrl,
  resolveR2ConfigForKey,
} from '../services/r2'
import { logAudit, prepareAuditLogInsert } from '../services/audit'
import { createProvider } from '../services/storage/factory'
import { StorageError } from '../services/storage/types'
import { relocateFile, relocationProvider } from '../services/fileRelocation'
import { normalizeStorageFilename, normalizeStoragePath } from '../services/storage/pathPolicy'
import { extractDirFromR2Key } from '../utils/r2Dir'
import { prepareEnqueueFileDeletionIfNeeded } from '../services/deleteQueue'
import {
  buildSharedDownloadResponse,
  buildSharedPreviewBytes,
  buildSharedPreviewText,
  IMAGE_INLINE_MAX_BYTES,
} from '../services/fileShareDownload'
import { sanitizeContentDispositionFilename } from '../services/r2'
import { getClientIp } from '../middleware/rateLimit'
import { prepareReleaseUploadReservation, fileConfigIdSql } from '../services/uploadReservations'
import {
  MAX_PREVIEW_RESPONSE_BYTES,
  limitedPreviewResponse,
  readBoundedResponseText,
} from '../services/previewResponsePolicy'
import {
  formatUpstreamFetchError,
  getFilenameExtension,
  isArchiveFile,
  normalizeContentType,
  resolvePreviewMode,
} from '../services/filePreview'
import { getExplicitProviderConfigId } from '../services/fileStorage'
import { fetchWithUpstreamTimeout } from '../services/upstreamFetch'

export { listFiles, listTrashFiles } from './fileListing'

/**
 * 下载文件
 *
 * 登录用户的前台直链下载入口：未登录一律 302 跳转登录页；
 * require_login=1 允许 owner、admin 和被指定授权的接收者下载；require_login=0 任何登录用户可下
 * （公开访客须走 /s、/f 分享链路，受口令/有效期/次数约束）。
 *
 * 已知边界（产品设计，非缺陷）：`require_login=0` 的语义是「登录后人人可下」，
 * 因此多租户部署下任何登录用户只要拿到文件 UUID 即可下载，且返回的预签名 URL
 * 在有效期内可被再次外传。该行为由 `.trellis/spec/worker/storage-security.md`
 * 的「Public Download Direct Link Login Gate」场景锁定；若要改为「必须走分享链路」，
 * 需先修改该规范与产品契约，不能只改这一处代码。
 *
 * @route GET /api/files/:id/download
 * @param request - HTTP 请求对象（未登录时 302 跳转登录页）
 * @param env - Cloudflare Workers 环境变量
 * @param fileId - 文件 ID
 * @returns 重定向到预签名下载 URL 或错误响应
 *
 * @example
 * // 成功响应 (302)
 * // 重定向到预签名下载 URL
 *
 * // 未登录 (302)
 * // 重定向到 /login?next=%2Fapi%2Ffiles%2F<id>%2Fdownload
 *
 * // 文件不存在 (404)
 * { "error": "文件不存在" }
 *
 * // 文件未完成上传 (400)
 * { "error": "文件未完成上传" }
 *
 * // 文件已过期 (410)
 * { "error": "文件已过期" }
 *
 * // 已登录非 owner/admin 下载 require_login=1 文件 (403)
 * { "error": "无权限" }
 *
 * // 存储配置未找到 (503)
 * { "error": "存储配置未找到" }
 *
 * // 文件过期时间无效 (500)
 * { "error": "文件过期时间无效" }
 *
 * // 存储上游下载失败 (502)
 * { "error": "文件下载失败：上游存储服务暂时不可用" }
 */
export async function downloadFile(request: Request, env: Env, fileId: string): Promise<Response> {
  const user = getUser(request)
  const file = await withD1Retry(env.DB)
    .prepare(
      `SELECT f.id, f.owner_id, f.filename, f.r2_key, f.expires_at, f.upload_status, f.require_login, f.config_id,
            u.status AS owner_status,
            EXISTS (
              SELECT 1 FROM file_user_shares fs
              JOIN users share_owner ON share_owner.id = fs.owner_id AND share_owner.status = 'active'
              WHERE fs.file_id = f.id AND fs.owner_id = f.owner_id AND fs.recipient_id = ?
            ) AS is_shared
     FROM files f
     LEFT JOIN users u ON u.id = f.owner_id
     WHERE f.id = ?
     LIMIT 1`
    )
    .bind(user?.id || '', fileId)
    .first()
  if (!file) {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (String((file as any).owner_status || '') !== 'active') {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (file.upload_status !== 'completed') {
    return jsonResponse({ error: '文件未完成上传' }, 400)
  }
  const expiresAt = new Date(String(file.expires_at))
  const expiresAtMs = expiresAt.getTime()
  if (Number.isNaN(expiresAtMs)) {
    return jsonResponse({ error: '文件过期时间无效' }, 500)
  }
  if (Date.now() > expiresAtMs) {
    return jsonResponse({ error: '文件已过期' }, 410)
  }

  // 登录门槛：未登录访客一律 302 到登录页（含短链 302 过来的 require_login=0 访客），
  // 避免仅凭文件 UUID 绕过 file_shares 的口令 / 有效期 / 次数限制
  if (!user) {
    const next = encodeURIComponent(`/api/files/${fileId}/download`)
    return redirect(`/login?next=${next}`, 302)
  }

  // require_login=1：允许 owner、admin 或被指定授权的接收者下载
  if (
    Number(file.require_login) === 1 &&
    user.role !== 'admin' &&
    String(file.owner_id) !== user.id &&
    Number(file.is_shared) !== 1
  ) {
    return jsonResponse({ error: '无权限' }, 403)
  }

  if (
    Number(file.require_login) === 1 &&
    Number(file.is_shared) === 1 &&
    String(file.owner_id) !== user.id &&
    user.role !== 'admin'
  ) {
    const sharedDownload = await buildSharedDownloadResponse(env, {
      r2_key: String(file.r2_key),
      filename: String(file.filename),
      expires_at: String(file.expires_at),
      config_id: file.config_id ? String(file.config_id) : null,
    })
    if (!sharedDownload.ok) {
      return jsonResponse({ error: sharedDownload.error.message }, sharedDownload.error.status)
    }
    await logAudit(env.DB, {
      actorUserId: user.id,
      action: 'FILE_DOWNLOAD',
      targetType: 'file',
      targetId: fileId,
      ip: getClientIp(request),
      userAgent: request.headers.get('User-Agent') || undefined,
      metadata: { require_login: 1, account_share: true },
    })
    return sharedDownload.response
  }

  const r2Key = String(file.r2_key)
  const explicitProviderConfigId = getExplicitProviderConfigId(file)
  if (explicitProviderConfigId) {
    const provider = await createProvider(env, explicitProviderConfigId)
    if (!provider) return jsonResponse({ error: '存储配置未找到' }, 503)

    try {
      const result = await provider.download(r2Key, String(file.filename), 3600)

      await logAudit(env.DB, {
        actorUserId: user.id,
        action: 'FILE_DOWNLOAD',
        targetType: 'file',
        targetId: fileId,
        ip: getClientIp(request),
        userAgent: request.headers.get('User-Agent') || undefined,
        metadata: { require_login: Number(file.require_login) },
      })

      if (result.kind === 'redirect') {
        return redirect(result.url, 302)
      }
      return result.response
    } catch (error) {
      return jsonResponse({ error: `文件下载失败：${formatUpstreamFetchError(error)}` }, 502)
    }
  }

  const loaded = await resolveR2ConfigForKey(env, r2Key)

  if (loaded) {
    const ttl = calcPresignedDownloadUrlTtlSeconds(expiresAt)
    const downloadUrl = await generateDownloadUrl(loaded.config, r2Key, String(file.filename), ttl)

    await logAudit(env.DB, {
      actorUserId: user.id,
      action: 'FILE_DOWNLOAD',
      targetType: 'file',
      targetId: fileId,
      ip: getClientIp(request),
      userAgent: request.headers.get('User-Agent') || undefined,
      metadata: { require_login: Number(file.require_login) },
    })

    return redirect(downloadUrl, 302)
  }

  return jsonResponse({ error: '存储配置未找到' }, 503)
}

/**
 * 预览文件
 *
 * @route GET /api/files/:id/preview
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @param fileId - 文件 ID
 * @returns 文件内容或预览信息
 *
 * @example
 * // 文本文件响应 (200)
 * // Content-Type: text/plain
 * // Body: 文件内容（限制 1MB）
 *
 * // 图片文件响应 (200)
 * // Content-Type: image/jpeg
 * // Body: 图片二进制数据
 *
 * // 文件不存在 (404)
 * { "error": "文件不存在" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 */
export async function previewFile(request: Request, env: Env, fileId: string): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const file = await withD1Retry(env.DB)
    .prepare(
      `SELECT f.id, f.owner_id, f.filename, f.r2_key, f.content_type, f.expires_at,
              f.upload_status, f.config_id,
              EXISTS (
                SELECT 1 FROM file_user_shares fs
                JOIN users share_owner ON share_owner.id = fs.owner_id AND share_owner.status = 'active'
                WHERE fs.file_id = f.id AND fs.owner_id = f.owner_id AND fs.recipient_id = ?
              ) AS is_shared
       FROM files f WHERE f.id = ? LIMIT 1`
    )
    .bind(user.id, fileId)
    .first()

  if (!file) {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (user.role !== 'admin' && file.owner_id !== user.id && Number(file.is_shared) !== 1) {
    return jsonResponse({ error: '无权限' }, 403)
  }
  if (file.upload_status !== 'completed') {
    return jsonResponse({ error: '文件未完成上传' }, 400)
  }

  const expiresAt = new Date(String(file.expires_at))
  const expiresAtMs = expiresAt.getTime()
  if (Number.isNaN(expiresAtMs)) {
    return jsonResponse({ error: '文件过期时间无效' }, 500)
  }
  if (Date.now() > expiresAtMs) {
    return jsonResponse({ error: '文件已过期' }, 410)
  }

  const contentType = normalizeContentType(file.content_type)
  const extension = getFilenameExtension(file.filename)
  if (isArchiveFile(contentType, extension)) {
    return jsonResponse({ error: '不支持预览压缩包' }, 415)
  }

  const mode = resolvePreviewMode(contentType, extension)
  if (!mode) {
    return jsonResponse({ error: '不支持预览该文件类型' }, 415)
  }

  const isShareRecipient =
    Number(file.is_shared) === 1 && String(file.owner_id) !== user.id && user.role !== 'admin'
  const sharedFile = {
    r2_key: String(file.r2_key),
    filename: String(file.filename),
    expires_at: String(file.expires_at),
    config_id: file.config_id ? String(file.config_id) : null,
  }

  if (isShareRecipient && mode.responseContentType.startsWith('image/')) {
    const preview = await buildSharedPreviewBytes(env, sharedFile, IMAGE_INLINE_MAX_BYTES)
    if (!preview.ok) return jsonResponse({ error: preview.error.message }, preview.error.status)
    const headers = new Headers({
      'Content-Type': mode.responseContentType,
      'Content-Disposition': `inline; filename="${sanitizeContentDispositionFilename(String(file.filename))}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    return new Response(preview.bytes, { status: 200, headers })
  }

  if (isShareRecipient && mode.kind === 'proxy') {
    const preview = await buildSharedPreviewText(env, sharedFile, MAX_PREVIEW_RESPONSE_BYTES)
    if (!preview.ok) return jsonResponse({ error: preview.error.message }, preview.error.status)
    const headers = new Headers({
      'Content-Type': mode.responseContentType,
      'Content-Disposition': `inline; filename="${sanitizeContentDispositionFilename(String(file.filename))}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    if (preview.truncated) headers.set('X-Preview-Truncated', 'true')
    return new Response(preview.text, { status: 200, headers })
  }

  const r2Key = String(file.r2_key)
  const explicitProviderConfigId = getExplicitProviderConfigId(file)
  if (explicitProviderConfigId) {
    const provider = await createProvider(env, explicitProviderConfigId)
    if (!provider) return jsonResponse({ error: '存储配置未找到' }, 503)

    try {
      const result = await provider.preview(
        r2Key,
        String(file.filename),
        600,
        mode.kind === 'redirect' ? mode.responseContentType : undefined
      )
      if (result.kind === 'redirect') {
        return redirect(result.url, 302)
      }
      return limitedPreviewResponse(result.response, mode.responseContentType)
    } catch (error) {
      return jsonResponse({ error: `生成预览链接失败：${formatUpstreamFetchError(error)}` }, 502)
    }
  }

  const loaded = await resolveR2ConfigForKey(env, r2Key)
  if (!loaded) return jsonResponse({ error: '存储配置未找到' }, 503)

  const ttl = calcPresignedDownloadUrlTtlSeconds(expiresAt)
  let previewUrl = ''
  try {
    previewUrl = await generatePreviewUrl(
      loaded.config,
      String(file.r2_key),
      String(file.filename),
      ttl,
      mode.kind === 'redirect' ? mode.responseContentType : undefined
    )
  } catch (error) {
    return jsonResponse({ error: `生成预览链接失败：${formatUpstreamFetchError(error)}` }, 502)
  }

  if (mode.kind === 'redirect') {
    return redirect(previewUrl, 302)
  }

  let response: Response
  try {
    // 上游预览经统一超时封装（GET 只读，超时按配置轻量重试）
    response = await fetchWithUpstreamTimeout(previewUrl, {
      headers: {
        Range: `bytes=0-${MAX_PREVIEW_RESPONSE_BYTES - 1}`,
      },
    })
  } catch (error) {
    return jsonResponse({ error: `预览内容获取失败：${formatUpstreamFetchError(error)}` }, 502)
  }
  if (response.status === 416) {
    try {
      // 416 回退：上游不支持 Range 语义时整段重取，仍经统一超时封装
      response = await fetchWithUpstreamTimeout(previewUrl, { method: 'GET' })
    } catch (error) {
      return jsonResponse({ error: `预览内容获取失败：${formatUpstreamFetchError(error)}` }, 502)
    }
  }
  if (!response.ok) {
    const text = await readBoundedResponseText(response).catch(() => '')
    console.error('[files] upstream preview rejected', { status: response.status, detail: text })
    return jsonResponse({ error: '预览内容获取失败' }, response.status || 502)
  }

  return limitedPreviewResponse(response, mode.responseContentType)
}

/**
 * 恢复已删除的文件
 *
 * @route POST /api/files/:id/restore
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @param fileId - 文件 ID
 * @returns JSON 响应，包含操作结果
 *
 * @example
 * // 成功响应 (200)
 * { "message": "文件已恢复" }
 *
 * // 文件不存在 (404)
 * { "error": "文件不存在" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 *
 * // 文件已过期，无法恢复 (410)
 * { "error": "文件已过期，无法恢复" }
 *
 * // 文件对象不存在，无法恢复 (409)
 * { "error": "文件对象不存在，无法恢复" }
 *
 * // 恢复校验失败 (502)
 * { "error": "文件恢复校验失败：..." }
 *
 * // 存储配置未找到 (503)
 * { "error": "存储配置未找到" }
 */
export async function restoreFile(request: Request, env: Env, fileId: string): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const file = await withD1Retry(env.DB)
    .prepare(
      'SELECT id, owner_id, r2_key, expires_at, upload_status, deleted_at, config_id FROM files WHERE id = ? LIMIT 1'
    )
    .bind(fileId)
    .first()

  if (!file) {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (user.role !== 'admin' && file.owner_id !== user.id) {
    return jsonResponse({ error: '无权限' }, 403)
  }
  if (file.upload_status !== 'deleted' || !file.deleted_at) {
    return jsonResponse({ error: '文件不在回收站' }, 400)
  }

  const expiresAt = new Date(String(file.expires_at)).getTime()
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    return jsonResponse({ error: '文件已过期，无法恢复' }, 410)
  }

  const r2Key = String(file.r2_key)
  const explicitProviderConfigId = getExplicitProviderConfigId(file)
  if (explicitProviderConfigId) {
    const provider = await createProvider(env, explicitProviderConfigId)
    if (!provider) return jsonResponse({ error: '存储配置未找到' }, 503)

    try {
      const exists = await provider.checkExists(r2Key)
      if (!exists) return jsonResponse({ error: '文件对象不存在，无法恢复' }, 409)
    } catch (error) {
      return jsonResponse({ error: `文件恢复校验失败：${formatUpstreamFetchError(error)}` }, 502)
    }

    const now = new Date().toISOString()
    const [restored] = await withD1Retry(env.DB).batch(
      prepareRestoreFileStatements(env, user, request, fileId, now)
    )
    return restored?.meta?.changes
      ? jsonResponse({ success: true })
      : jsonResponse({ error: '文件已变更或正在永久删除，无法恢复' }, 409)
  }

  const loaded = await resolveR2ConfigForKey(env, r2Key)
  if (!loaded) return jsonResponse({ error: '存储配置未找到' }, 503)

  // 对齐 provider 分支：恢复前校验 R2 对象仍存在，避免恢复出无对象的「完成」空壳
  // （delete_queue 清理重试期间对象可能已被删除）。HEAD 异常按现有错误体系返回 502。
  try {
    const exists = await checkObjectExists(loaded.config, r2Key)
    if (!exists) {
      return jsonResponse({ error: '文件对象不存在，无法恢复' }, 409)
    }
  } catch (error) {
    return jsonResponse({ error: `文件恢复校验失败：${formatUpstreamFetchError(error)}` }, 502)
  }

  const now = new Date().toISOString()
  const [restored] = await withD1Retry(env.DB).batch(
    prepareRestoreFileStatements(env, user, request, fileId, now)
  )
  if (!restored?.meta?.changes)
    return jsonResponse({ error: '文件已变更或正在永久删除，无法恢复' }, 409)

  return jsonResponse({ success: true })
}

// ── 回收站 / 恢复 / 永久删除的共享语句组装 ──
//
// 单条端点与批量端点共用（code-reuse 约束：SQL 不复制粘贴）。
// 三个 helper 只组装语句，不做守卫——守卫（存在性/权限/状态/对象校验）
// 由调用方完成后再调用。

/** 组装「移入回收站」batch 语句：状态切换 + reservation 释放 + audit（FILE_DELETE）。 */
function prepareRecycleFileStatements(
  env: Env,
  user: { id: string },
  request: Request,
  fileId: string,
  nowIso: string
): D1PreparedStatement[] {
  return [
    withD1Retry(env.DB)
      .prepare(
        "UPDATE files SET upload_status = 'deleted', deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
      )
      .bind(nowIso, fileId),
    withD1Retry(env.DB)
      .prepare(
        "UPDATE upload_reservations SET status = ?, updated_at = ? WHERE file_id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM files WHERE id = ? AND upload_status = 'deleted')"
      )
      .bind('released', nowIso, fileId, fileId),
    prepareAuditLogInsert(
      env.DB,
      {
        actorUserId: user.id,
        action: 'FILE_DELETE',
        targetType: 'file',
        targetId: fileId,
        ip: getClientIp(request),
        userAgent: request.headers.get('User-Agent') || undefined,
        metadata: { recycleBin: true },
      },
      nowIso
    ),
  ]
}

/**
 * 组装「恢复」batch 语句：状态回滚 + reservation 释放 + 关闭未处理入队 + audit（FILE_RESTORE）。
 *
 * 只有尚未开始物理删除的回收站行可以恢复。队列关闭语句校验恢复后的状态，
 * 清理任务读取快照后仍需原子领取，不能仅凭旧快照删除恢复后的对象。
 */
function prepareRestoreFileStatements(
  env: Env,
  user: { id: string },
  request: Request,
  fileId: string,
  nowIso: string
): D1PreparedStatement[] {
  return [
    withD1Retry(env.DB)
      .prepare(
        `UPDATE files SET upload_status = 'completed', deleted_at = NULL, multipart_upload_id = NULL WHERE id = ? AND upload_status = 'deleted' AND deleted_at IS NOT NULL AND deletion_started_at IS NULL
         AND EXISTS (SELECT 1 FROM users u WHERE u.id = files.owner_id AND u.status = 'active'
           AND files.size + COALESCE((SELECT SUM(size) FROM files used WHERE used.owner_id = u.id
             AND used.upload_status = 'completed' AND used.deleted_at IS NULL AND used.expires_at > ?), 0)
             + COALESCE((SELECT SUM(reserved_bytes) FROM upload_reservations WHERE user_id = u.id AND status = 'active'), 0) <= u.quota_bytes)
         AND (SELECT COALESCE(SUM(used.size), 0) FROM files used
           WHERE used.upload_status IN ('completed', 'deleted') AND (
             ${fileConfigIdSql('used')} = ${fileConfigIdSql('files')}
           )) + COALESCE((SELECT SUM(reserved_bytes) FROM upload_reservations WHERE status = 'active'
             AND r2_config_id = ${fileConfigIdSql('files')}), 0)
           <= COALESCE(
             (SELECT quota_bytes FROM r2_configs WHERE id = ${fileConfigIdSql('files')} AND quota_bytes > 0),
             (SELECT quota_bytes FROM webdav_configs WHERE id = ${fileConfigIdSql('files')} AND quota_bytes > 0), ?)`
      )
      .bind(fileId, nowIso, getTotalStorage(env)),
    withD1Retry(env.DB)
      .prepare(
        "UPDATE upload_reservations SET status = ?, updated_at = ? WHERE file_id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM files WHERE id = ? AND upload_status = 'completed' AND deleted_at IS NULL AND deletion_started_at IS NULL)"
      )
      .bind('released', nowIso, fileId, fileId),
    withD1Retry(env.DB)
      .prepare(
        "UPDATE delete_queue SET processed_at = ? WHERE file_id = ? AND processed_at IS NULL AND orphan_multipart = 0 AND EXISTS (SELECT 1 FROM files WHERE files.id = delete_queue.file_id AND upload_status = 'completed' AND deleted_at IS NULL AND deletion_started_at IS NULL)"
      )
      .bind(nowIso, fileId),
    prepareAuditLogInsert(
      env.DB,
      {
        actorUserId: user.id,
        action: 'FILE_RESTORE',
        targetType: 'file',
        targetId: fileId,
        ip: getClientIp(request),
        userAgent: request.headers.get('User-Agent') || undefined,
      },
      nowIso,
      {
        sql: "EXISTS (SELECT 1 FROM files WHERE id = ? AND upload_status = 'completed' AND deleted_at IS NULL AND deletion_started_at IS NULL)",
        params: [fileId],
      }
    ),
  ]
}

/**
 * 组装「永久删除」batch 语句。
 *
 * @param opts.explicit true = explicit-provider 直删路径
 *                      （release + DELETE file_shares + DELETE files + audit，
 *                       第 3 条的 meta.changes 即 deleted 计数）；
 *                      false = R2 走 delete_queue 路径
 *                      （enqueue + audit，第 1 条的 meta.changes 即 queued 计数）。
 * @param opts.r2Key delete_queue 路径（explicit=false）必需的 R2 对象键。
 */
function preparePermanentDeleteFileStatements(
  env: Env,
  user: { id: string },
  request: Request,
  fileId: string,
  nowIso: string,
  opts: { explicit: boolean; r2Key?: string; deletionToken?: string }
): D1PreparedStatement[] {
  if (opts.explicit) {
    if (!opts.deletionToken) throw new Error('物理删除缺少领取凭据')
    return [
      ...prepareClaimedFileCleanup(env.DB, fileId, opts.deletionToken, nowIso),
      prepareAuditLogInsert(
        env.DB,
        {
          actorUserId: user.id,
          action: 'FILE_DELETE_PERMANENT',
          targetType: 'file',
          targetId: fileId,
          ip: getClientIp(request),
          userAgent: request.headers.get('User-Agent') || undefined,
        },
        nowIso
      ),
    ]
  }
  if (!opts.r2Key) {
    throw new Error('delete_queue 路径缺少 r2Key')
  }
  return [
    prepareEnqueueFileDeletionIfNeeded(env.DB, { id: fileId, r2_key: opts.r2Key }, nowIso),
    withD1Retry(env.DB).prepare('DELETE FROM file_user_shares WHERE file_id = ?').bind(fileId),
    prepareAuditLogInsert(
      env.DB,
      {
        actorUserId: user.id,
        action: 'FILE_DELETE_PERMANENT',
        targetType: 'file',
        targetId: fileId,
        ip: getClientIp(request),
        userAgent: request.headers.get('User-Agent') || undefined,
      },
      nowIso
    ),
  ]
}

/**
 * 判断 provider 异常是否表示远端对象不存在（404/NotFound）。
 * 永久删除路径会忽略「远端已缺失」继续清理本地记录，其余真实失败仅补 warn 日志不阻塞删除。
 */
function isRemoteObjectMissingError(error: unknown): boolean {
  return (
    error instanceof StorageError && (error.httpStatusCode === 404 || error.code === 'NotFound')
  )
}

/** 回收站永久删除的每页文件数：分页批处理，避免回收站积压时单请求超时 / 触顶子请求上限 */
const TRASH_PERMANENT_DELETE_PAGE_SIZE = 100

/**
 * 永久删除回收站中的所有文件
 *
 * @route DELETE /api/files/trash/permanent
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @returns JSON 响应，包含删除统计
 *
 * @example
 * // 成功响应 (200)
 * {
 *   "success": true,
 *   "deleted": 5,
 *   "queued": 2,
 *   "total": 7
 * }
 *
 * // 未授权 (401)
 * { "error": "未授权" }
 *
 * // 存储配置未找到 (503)
 * { "error": "存储配置未找到" }
 */
export async function permanentlyDeleteTrashFiles(request: Request, env: Env): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const now = new Date().toISOString()
  const ip = getClientIp(request)
  const userAgent = request.headers.get('User-Agent') || undefined
  let deleted = 0
  let queued = 0
  let total = 0

  // 游标分页（id 升序）：每页逐文件处理，任一文件失败即抛出中断，
  // 已处理文件已落库，未处理文件下次调用从游标头部继续（部分成功可重试续跑）。
  let cursor: string | null = null
  for (;;) {
    const { results } = await withD1Retry(env.DB)
      .prepare(
        `SELECT id, owner_id, r2_key, upload_status, deleted_at, config_id
     FROM files
     WHERE owner_id = ? AND upload_status = 'deleted' AND deleted_at IS NOT NULL
       AND id > ?
     ORDER BY id ASC
     LIMIT ?`
      )
      .bind(user.id, cursor ?? '', TRASH_PERMANENT_DELETE_PAGE_SIZE)
      .all<Record<string, unknown>>()

    const files: Record<string, unknown>[] = results || []
    if (!files.length) break
    total += files.length

    for (const file of files) {
      cursor = String(file.id)
      const fileId = String(file.id)
      const r2Key = String(file.r2_key)
      const explicitProviderConfigId = getExplicitProviderConfigId(file)

      if (explicitProviderConfigId) {
        const provider = await createProvider(env, explicitProviderConfigId)
        if (!provider) return jsonResponse({ error: '存储配置未找到' }, 503)
        const deletionToken = await claimFileDeletion(env.DB, fileId, r2Key)
        if (!deletionToken) continue

        try {
          await provider.delete(r2Key)
        } catch (error) {
          // 404 可以完成本地清理；其他失败保留行并入队重试。
          if (!isRemoteObjectMissingError(error)) {
            console.warn('[files] provider delete failed', { fileId, error })
            await prepareEnqueueFileDeletionIfNeeded(
              env.DB,
              { id: fileId, r2_key: r2Key },
              now
            ).run()
            throw error
          }
        }

        const batchResults = await withD1Retry(env.DB).batch([
          ...prepareClaimedFileCleanup(env.DB, fileId, deletionToken, now),
          prepareAuditLogInsert(
            env.DB,
            {
              actorUserId: user.id,
              action: 'FILE_DELETE_PERMANENT',
              targetType: 'file',
              targetId: fileId,
              ip,
              userAgent,
            },
            now
          ),
        ])
        deleted += Number(batchResults?.[2]?.meta?.changes || 0)
        continue
      }

      const [queueInsertResult] = await withD1Retry(env.DB).batch([
        prepareEnqueueFileDeletionIfNeeded(env.DB, { id: fileId, r2_key: r2Key }, now),
        withD1Retry(env.DB).prepare('DELETE FROM file_user_shares WHERE file_id = ?').bind(fileId),
        prepareAuditLogInsert(
          env.DB,
          {
            actorUserId: user.id,
            action: 'FILE_DELETE_PERMANENT',
            targetType: 'file',
            targetId: fileId,
            ip,
            userAgent,
          },
          now
        ),
      ])
      queued += Number(queueInsertResult?.meta?.changes || 0)
    }

    // 不足一页说明已取完，避免再发一次空查询
    if (files.length < TRASH_PERMANENT_DELETE_PAGE_SIZE) break
  }

  return jsonResponse({ success: true, deleted, queued, total })
}

/**
 * 永久删除单个文件
 *
 * @route DELETE /api/files/:id/permanent
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @param fileId - 文件 ID
 * @returns JSON 响应，包含操作结果
 *
 * @example
 * // 成功响应 (200)
 * { "success": true }
 *
 * // 文件不存在 (404)
 * { "error": "文件不存在" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 */
export async function permanentlyDeleteFile(
  request: Request,
  env: Env,
  fileId: string
): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const file = await withD1Retry(env.DB)
    .prepare(
      'SELECT id, owner_id, r2_key, upload_status, deleted_at, config_id FROM files WHERE id = ? LIMIT 1'
    )
    .bind(fileId)
    .first()

  if (!file) {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (user.role !== 'admin' && file.owner_id !== user.id) {
    return jsonResponse({ error: '无权限' }, 403)
  }
  if (file.upload_status !== 'deleted' || !file.deleted_at) {
    return jsonResponse({ error: '请先将文件移入回收站' }, 400)
  }

  const now = new Date().toISOString()
  const r2Key = String(file.r2_key)
  const explicitProviderConfigId = getExplicitProviderConfigId(file)

  if (explicitProviderConfigId) {
    const provider = await createProvider(env, explicitProviderConfigId)
    if (!provider) return jsonResponse({ error: '存储配置未找到' }, 503)
    const deletionToken = await claimFileDeletion(env.DB, fileId, r2Key)
    if (!deletionToken) return jsonResponse({ error: '文件已变更或正在永久删除' }, 409)

    try {
      await provider.delete(r2Key)
    } catch (error) {
      // 404 可以完成本地清理；其他失败保留行并入队重试。
      if (!isRemoteObjectMissingError(error)) {
        console.warn('[files] provider delete failed', { fileId, error })
        await prepareEnqueueFileDeletionIfNeeded(env.DB, { id: fileId, r2_key: r2Key }, now).run()
        throw error
      }
    }

    await withD1Retry(env.DB).batch(
      preparePermanentDeleteFileStatements(env, user, request, fileId, now, {
        explicit: true,
        deletionToken,
      })
    )

    return jsonResponse({ success: true, queued: false })
  }

  const [queueInsertResult] = await withD1Retry(env.DB).batch(
    preparePermanentDeleteFileStatements(env, user, request, fileId, now, {
      explicit: false,
      r2Key,
    })
  )
  const queued = Number(queueInsertResult?.meta?.changes || 0) > 0

  return jsonResponse({ success: true, queued })
}

// ── 重命名 ──

/**
 * 判断 provider 异常是否表示对象在远端不存在。
 */
function isRenameObjectMissingError(error: unknown): boolean {
  return (
    error instanceof StorageError && (error.httpStatusCode === 404 || error.code === 'NotFound')
  )
}

/**
 * 从既有 r2_key 推导重命名后的 key：保留最后一段之前的全部前缀（configId 与目录），
 * 仅替换尾段文件名。对 `storage/<configId>/<dir>/<name>` 与 `flares3/<configId>/<name>`
 * 两种结构同样成立。
 */
function buildRenamedR2Key(r2Key: string, newFilename: string): string {
  const lastSlash = r2Key.lastIndexOf('/')
  const prefix = lastSlash >= 0 ? r2Key.slice(0, lastSlash + 1) : ''
  return `${prefix}${newFilename}`
}

// 仅结构化前缀（`<prefix>/<configId>/...`）支持目录移动；legacy / 未知前缀的
// key 没有稳定的 configId 段与目录位，移动语义不成立。
const MOVE_SUPPORTED_PREFIXES = new Set(['flares3', 'storage'])

/**
 * 从既有 r2_key 推导「移动到目标目录」后的 key：保留 `<prefix>/<configId>` 两段
 * 与尾段文件名，替换中间的目录部分为 targetDir（空=根）。
 *
 * targetDir 必须是已校验、无首尾斜杠的目录（见 normalizeStoragePath）。
 * 对 `flares3/<configId>/<dir?>/<name>` 与 `storage/<configId>/<dir?>/<name>` 成立；
 * 结构不符（段数不足 / 未知前缀）返回 null，由调用方拒绝。
 */
function buildMovedR2Key(r2Key: string, targetDir: string): string | null {
  const parts = String(r2Key ?? '')
    .split('/')
    .filter(Boolean)
  if (parts.length < 3) return null
  if (!MOVE_SUPPORTED_PREFIXES.has(parts[0])) return null
  const prefix = parts[0]
  const configSeg = parts[1]
  const filename = parts[parts.length - 1]
  const dirPart = targetDir ? `${targetDir}/` : ''
  return `${prefix}/${configSeg}/${dirPart}${filename}`
}

async function changeFileLocation(
  request: Request,
  env: Env,
  userId: string,
  fileId: string,
  file: Record<string, unknown>,
  oldKey: string,
  newKey: string,
  change: { filename: string } | { dir: string }
): Promise<Response | null> {
  const occupied = await withD1Retry(env.DB)
    .prepare('SELECT id FROM files WHERE r2_key = ? AND id != ? LIMIT 1')
    .bind(newKey, fileId)
    .first('id')
  if (occupied) return jsonResponse({ error: '同名文件已存在' }, 409)
  const configId = file.config_id ? String(file.config_id) : null
  const provider = await relocationProvider(env, oldKey, configId)
  if (!provider) return jsonResponse({ error: '存储配置未找到' }, 503)
  const label = 'filename' in change ? '重命名' : '移动'
  try {
    if (await provider.checkExists(newKey)) return jsonResponse({ error: '同名文件已存在' }, 409)
  } catch (error) {
    return jsonResponse({ error: `文件${label}校验失败：${formatUpstreamFetchError(error)}` }, 502)
  }
  try {
    const status = await relocateFile(env.DB, provider, {
      fileId,
      oldKey,
      newKey,
      configId,
      size: Number(file.size),
      filename: 'filename' in change ? change.filename : undefined,
      audit: {
        actorUserId: userId,
        action: 'filename' in change ? 'FILE_RENAME' : 'FILE_MOVE',
        targetType: 'file',
        targetId: fileId,
        ip: getClientIp(request),
        userAgent: request.headers.get('User-Agent') || undefined,
        metadata:
          'filename' in change
            ? {
                oldKey,
                newKey,
                oldFilename: String(file.filename || ''),
                newFilename: change.filename,
              }
            : { oldKey, newKey, oldDir: extractDirFromR2Key(oldKey, configId), newDir: change.dir },
      },
    })
    if (status === 'conflict') return jsonResponse({ error: '文件状态已变化，请刷新后重试' }, 409)
    if (status === 'failed') return jsonResponse({ error: '文件记录更新失败，已恢复原路径' }, 503)
    if (status === 'pending') return jsonResponse({ error: '文件路径正在恢复，请稍后刷新' }, 503)
    return null
  } catch (error) {
    if (isRenameObjectMissingError(error))
      return jsonResponse({ error: `文件对象不存在，无法${label}` }, 409)
    return jsonResponse({ error: `文件${label}失败：${formatUpstreamFetchError(error)}` }, 502)
  }
}

/**
 * 重命名文件（更新 D1 登记记录与存储 key 尾段）
 *
 * 与目录移动共用持久化操作记录，文件更新与成功审计在同一事务内完成。
 *
 * @route POST /api/files/:id/rename
 * @param request - HTTP 请求对象（需要认证，owner 或 admin）
 * @param env - Cloudflare Workers 环境变量
 * @param fileId - 文件 ID
 * @returns JSON 响应，包含新文件名与新存储 key
 *
 * @example
 * // 请求体
 * { "new_name": "report-final.pdf" }
 *
 * // 成功响应 (200)
 * {
 *   "success": true,
 *   "filename": "report-final.pdf",
 *   "r2_key": "storage/config-1/docs/report-final.pdf"
 * }
 *
 * // 未授权 (401)
 * { "error": "未授权" }
 *
 * // 文件不存在 (404)
 * { "error": "文件不存在" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 *
 * // 文件未完成上传 / 状态不符 (409)
 * { "error": "仅完成上传的文件可重命名" }
 *
 * // 新文件名与原文件名相同 (400)
 * { "error": "新文件名与原文件名相同" }
 *
 * // 文件名非法（含路径分隔符、控制字符等）(400)
 * { "error": "文件名不能包含路径分隔符" }
 *
 * // 同名文件已存在（D1 记录或远端对象占用）(409)
 * { "error": "同名文件已存在" }
 *
 * // 文件对象在远端不存在 (409)
 * { "error": "文件对象不存在，无法重命名" }
 *
 * // 并发状态下守卫 UPDATE 未命中 (409)
 * { "error": "文件状态已变化，请刷新后重试" }
 *
 * // 存储配置未找到 (503)
 * { "error": "存储配置未找到" }
 *
 * // 上游存储失败 (502)
 * { "error": "文件重命名失败：上游存储服务暂时不可用" }
 */
export async function renameFile(request: Request, env: Env, fileId: string): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  let rawNewName = ''
  try {
    const body = await parseJson<{ new_name?: string }>(request)
    rawNewName = String(body.new_name || '').trim()
  } catch (error) {
    return invalidJsonBodyResponse(error, '请求格式错误')
  }

  if (!rawNewName) {
    return jsonResponse({ error: '缺少 new_name' }, 400)
  }

  const file = await withD1Retry(env.DB)
    .prepare(
      'SELECT id, owner_id, filename, r2_key, size, upload_status, deleted_at, config_id FROM files WHERE id = ? LIMIT 1'
    )
    .bind(fileId)
    .first()

  if (!file) {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (user.role !== 'admin' && file.owner_id !== user.id) {
    return jsonResponse({ error: '无权限' }, 403)
  }
  if (file.upload_status !== 'completed' || file.deleted_at) {
    return jsonResponse({ error: '仅完成上传的文件可重命名' }, 409)
  }

  const nameResult = normalizeStorageFilename(rawNewName)
  if (!nameResult.ok) {
    return jsonResponse({ error: nameResult.message }, 400)
  }

  const oldKey = String(file.r2_key)
  const newKey = buildRenamedR2Key(oldKey, nameResult.key)
  if (newKey === oldKey) {
    return jsonResponse({ error: '新文件名与原文件名相同' }, 400)
  }

  const error = await changeFileLocation(request, env, user.id, fileId, file, oldKey, newKey, {
    filename: nameResult.key,
  })
  if (error) return error
  return jsonResponse({ success: true, filename: nameResult.key, r2_key: newKey })
}

/**
 * 移动文件到目标目录（库模式目录化视图）
 *
 * 复用重命名的占用检查和失败补偿：保留 r2_key 的
 * `<prefix>/<configId>` 两段与文件名，仅替换中间目录段为目标目录（空=根）。
 * 仅支持同 config 内移动（key 结构化前缀 flares3 / storage）；legacy / 未知
 * 前缀的 key 无稳定目录位，返回 409 拒绝。
 *
 * @route POST /api/files/:id/move
 * @param request - HTTP 请求对象（需要认证；body `{ dir: string }`，dir 空=根）
 * @param env - Cloudflare Workers 环境变量
 * @param fileId - 文件 ID
 * @returns JSON 响应，包含操作结果
 *
 * @example
 * // 成功响应 (200)
 * { "success": true, "r2_key": "flares3/cfg/images/a.png", "dir": "images" }
 *
 * // 请求体非法 JSON (400)
 * { "error": "请求格式错误" }
 *
 * // 目标目录非法（含穿越、反斜杠、控制字符等）(400)
 * { "error": "路径不能包含 . 或 .." }
 *
 * // 文件不存在 (404)
 * { "error": "文件不存在" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 *
 * // 文件未完成上传 / 状态不符 (409)
 * { "error": "仅完成上传的文件可移动" }
 *
 * // 目标目录与当前目录相同 (400)
 * { "error": "目标目录与当前目录相同" }
 *
 * // 文件存储结构不支持目录移动（legacy / 未知前缀）(409)
 * { "error": "该文件的存储结构不支持移动到目录" }
 *
 * // 同名文件已存在（D1 记录或远端对象占用）(409)
 * { "error": "同名文件已存在" }
 *
 * // 文件对象在远端不存在 (409)
 * { "error": "文件对象不存在，无法移动" }
 *
 * // 并发状态下守卫 UPDATE 未命中 (409)
 * { "error": "文件状态已变化，请刷新后重试" }
 *
 * // 存储配置未找到 (503)
 * { "error": "存储配置未找到" }
 *
 * // 上游存储失败 (502)
 * { "error": "文件移动失败：上游存储服务暂时不可用" }
 */
export async function moveFile(request: Request, env: Env, fileId: string): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  let rawDir = ''
  try {
    const body = await parseJson<{ dir?: string }>(request)
    rawDir = String(body.dir ?? '')
  } catch (error) {
    return invalidJsonBodyResponse(error, '请求格式错误')
  }

  // 目标目录校验：显式拒绝穿越 / 非法段（不用 normalizeDirParam 的静默归根）
  const dirResult = normalizeStoragePath(rawDir, { allowEmpty: true, allowTrailingSlash: true })
  if (!dirResult.ok) {
    return jsonResponse({ error: dirResult.message }, 400)
  }
  const targetDir = dirResult.key.replace(/\/+$/, '')

  const file = await withD1Retry(env.DB)
    .prepare(
      'SELECT id, owner_id, filename, r2_key, size, upload_status, deleted_at, config_id FROM files WHERE id = ? LIMIT 1'
    )
    .bind(fileId)
    .first()

  if (!file) {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (user.role !== 'admin' && file.owner_id !== user.id) {
    return jsonResponse({ error: '无权限' }, 403)
  }
  if (file.upload_status !== 'completed' || file.deleted_at) {
    return jsonResponse({ error: '仅完成上传的文件可移动' }, 409)
  }

  const oldKey = String(file.r2_key)
  const newKey = buildMovedR2Key(oldKey, targetDir)
  if (!newKey) {
    return jsonResponse({ error: '该文件的存储结构不支持移动到目录' }, 409)
  }
  if (newKey === oldKey) {
    return jsonResponse({ error: '目标目录与当前目录相同' }, 400)
  }

  const error = await changeFileLocation(request, env, user.id, fileId, file, oldKey, newKey, {
    dir: targetDir,
  })
  if (error) return error
  return jsonResponse({ success: true, r2_key: newKey, dir: targetDir })
}

/**
 * 新建空目录（库模式）
 *
 * 目录视图默认完全派生自 files.r2_key；无文件的目录派生不出来。此接口向
 * file_dirs 登记一条「空目录」，使其在目录视图可见、可作为上传目标。首个文件
 * 上传进该目录后由前缀聚合接管，登记行成为冗余（可经「删除空目录」清理）。
 *
 * 幂等：重复登记（owner_id+dir 唯一）命中 OR IGNORE，changes=0 仍返回成功。
 * 目录经 normalizeStoragePath 清洗（拒绝反斜杠/控制字符/`.`/`..`/前导斜杠/空段），
 * 去尾斜杠后不得为空（根目录不入表）。owner 恒为当前登录用户。
 *
 * @route POST /api/files/dirs
 * @param request - HTTP 请求对象（body: { dir: string }）
 * @param env - Cloudflare Workers 环境变量
 * @returns 登记结果或错误响应
 *
 * @example
 * // 成功响应 (200)
 * { "success": true, "dir": "docs/2024" }
 *
 * // 目录为空或非法 (400)
 * { "error": "目录不能为空" }
 *
 * // 未登录 (401)
 * { "error": "未授权" }
 */
export async function createFileDir(request: Request, env: Env): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  let rawDir = ''
  try {
    const body = await parseJson<{ dir?: string }>(request)
    rawDir = String(body.dir ?? '')
  } catch (error) {
    return invalidJsonBodyResponse(error, '请求格式错误')
  }

  // 复用 move 的清洗口径：显式拒绝穿越/非法段，不静默归根
  const dirResult = normalizeStoragePath(rawDir, { allowEmpty: true, allowTrailingSlash: true })
  if (!dirResult.ok) {
    return jsonResponse({ error: dirResult.message }, 400)
  }
  const dir = dirResult.key.replace(/\/+$/, '')
  if (!dir) {
    return jsonResponse({ error: '目录不能为空' }, 400)
  }

  // INSERT OR IGNORE 幂等；登记 + 审计作单 batch 语义写入（对齐 move 口径）。
  // owner 恒为当前用户，满足 file_dirs owner 存在性 trigger 护栏。
  const now = new Date().toISOString()
  await withD1Retry(env.DB).batch([
    withD1Retry(env.DB)
      .prepare(
        'INSERT OR IGNORE INTO file_dirs (id, owner_id, dir, created_at) VALUES (?, ?, ?, ?)'
      )
      .bind(crypto.randomUUID(), user.id, dir, now),
    prepareAuditLogInsert(
      env.DB,
      {
        actorUserId: user.id,
        action: 'FILE_DIR_CREATE',
        targetType: 'file_dir',
        targetId: dir,
        ip: getClientIp(request),
        userAgent: request.headers.get('User-Agent') || undefined,
        metadata: { dir },
      },
      now
    ),
  ])

  return jsonResponse({ success: true, dir })
}

/**
 * 删除空目录登记（库模式）
 *
 * 仅删除 file_dirs 中的「空目录」登记行，不触碰任何文件对象。删除前校验目录
 * 「真空」：扫描当前用户已完成、未删除的文件（口径同 /api/files/dirs 的内存聚合，
 * 用 extractDirFromR2Key 派生目录），若存在落在该目录或其子目录下的文件 → 409。
 *
 * 删除 + 审计作单 batch；登记不存在（changes=0）→ 404。owner 恒为当前登录用户。
 *
 * @route DELETE /api/files/dirs
 * @param request - HTTP 请求对象（body: { dir: string }）
 * @param env - Cloudflare Workers 环境变量
 * @returns 删除结果或错误响应
 *
 * @example
 * // 成功响应 (200)
 * { "success": true, "dir": "docs/2024" }
 *
 * // 目录为空或非法 (400)
 * { "error": "目录不能为空" }
 *
 * // 未登录 (401)
 * { "error": "未授权" }
 *
 * // 目录登记不存在 (404)
 * { "error": "目录不存在" }
 *
 * // 目录非空 (409)
 * { "error": "目录非空" }
 */
export async function deleteFileDir(request: Request, env: Env): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  let rawDir = ''
  try {
    const body = await parseJson<{ dir?: string }>(request)
    rawDir = String(body.dir ?? '')
  } catch (error) {
    return invalidJsonBodyResponse(error, '请求格式错误')
  }

  const dirResult = normalizeStoragePath(rawDir, { allowEmpty: true, allowTrailingSlash: true })
  if (!dirResult.ok) {
    return jsonResponse({ error: dirResult.message }, 400)
  }
  const dir = dirResult.key.replace(/\/+$/, '')
  if (!dir) {
    return jsonResponse({ error: '目录不能为空' }, 400)
  }

  // 真空校验：扫描 owner 的完成态在册文件并派生目录（口径同 listFileDirs 内存聚合）。
  // 命中该目录或其子目录即视为非空。扫描上限与 listFileDirs 一致（超限截断属非 P0；
  // 对删除而言误判为空只会删掉冗余登记行，目录仍由文件派生可见，无数据损坏）。
  const EMPTINESS_SCAN_MAX_ROWS = 5000
  const rows = await withD1Retry(env.DB)
    .prepare(
      "SELECT r2_key, config_id FROM files WHERE owner_id = ? AND upload_status = 'completed' AND deleted_at IS NULL LIMIT ?"
    )
    .bind(user.id, EMPTINESS_SCAN_MAX_ROWS)
    .all()
  const prefix = `${dir}/`
  for (const row of rows.results || []) {
    const fileDir = extractDirFromR2Key(
      (row as { r2_key?: unknown }).r2_key,
      (row as { config_id?: unknown }).config_id
    )
    if (fileDir === dir || fileDir.startsWith(prefix)) {
      return jsonResponse({ error: '目录非空' }, 409)
    }
  }

  // 删除 + 审计单 batch（对齐 move：batch 内审计即使 guard 未命中亦落库）
  const now = new Date().toISOString()
  const [deleteResult] = await withD1Retry(env.DB).batch([
    withD1Retry(env.DB)
      .prepare('DELETE FROM file_dirs WHERE owner_id = ? AND dir = ?')
      .bind(user.id, dir),
    prepareAuditLogInsert(
      env.DB,
      {
        actorUserId: user.id,
        action: 'FILE_DIR_DELETE',
        targetType: 'file_dir',
        targetId: dir,
        ip: getClientIp(request),
        userAgent: request.headers.get('User-Agent') || undefined,
        metadata: { dir },
      },
      now
    ),
  ])

  if (!deleteResult?.meta?.changes) {
    return jsonResponse({ error: '目录不存在' }, 404)
  }

  return jsonResponse({ success: true, dir })
}

/**
 * 删除文件（移至回收站）
 *
 * @route DELETE /api/files/:id
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @param fileId - 文件 ID
 * @returns JSON 响应，包含操作结果
 *
 * @example
 * // 成功响应 (200)
 * { "success": true }
 *
 * // 文件不存在 (404)
 * { "error": "文件不存在" }
 *
 * // 无权限 (403)
 * { "error": "无权限" }
 */
export async function deleteFile(request: Request, env: Env, fileId: string): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const file = await withD1Retry(env.DB)
    .prepare('SELECT id, owner_id, upload_status, deleted_at FROM files WHERE id = ? LIMIT 1')
    .bind(fileId)
    .first()

  if (!file) {
    return jsonResponse({ error: '文件不存在' }, 404)
  }
  if (user.role !== 'admin' && file.owner_id !== user.id) {
    return jsonResponse({ error: '无权限' }, 403)
  }
  if (file.upload_status === 'deleted' || file.deleted_at) {
    return jsonResponse({ error: '文件已在回收站' }, 400)
  }

  const now = new Date().toISOString()
  await withD1Retry(env.DB).batch(prepareRecycleFileStatements(env, user, request, fileId, now))

  return jsonResponse({ success: true, queued: false, recycled: true })
}

// ── 文件批量操作 ──

/** 单次批量请求的 ids 上限（每文件一个 batch，与清空回收站单页 100 同量级） */
const FILES_BATCH_MAX_IDS = 100

type SkippedReason =
  | 'not_found'
  | 'forbidden'
  | 'already_trashed'
  | 'not_in_trash'
  | 'expired'
  | 'object_missing'
  | 'config_missing'
  | 'check_failed'

/**
 * 解析批量请求 body 的 ids 契约（对齐 batchDeleteAudit）：
 * trim → 去空 → Set 去重；空 → 400；超上限 → 400。
 */
async function parseBatchFileIds(request: Request): Promise<string[] | Response> {
  let body: { ids?: unknown }
  try {
    body = await parseJson<{ ids?: unknown }>(request)
  } catch (error) {
    return invalidJsonBodyResponse(error)
  }

  const rawIds = Array.isArray(body.ids) ? body.ids : []
  const ids = Array.from(new Set(rawIds.map((value) => String(value ?? '').trim()).filter(Boolean)))
  if (!ids.length) {
    return jsonResponse({ error: 'ids 不能为空' }, 400)
  }
  if (ids.length > FILES_BATCH_MAX_IDS) {
    return jsonResponse({ error: '一次最多处理 100 个文件' }, 400)
  }
  return ids
}

function buildSkipped(id: string, reason: SkippedReason) {
  return { id, reason }
}

/** 批量操作共用的权限守卫：admin 放行，其余仅限本人文件。 */
function isBatchFileForbidden(user: { id: string; role: string }, ownerId: unknown): boolean {
  return user.role !== 'admin' && String(ownerId) !== user.id
}

/**
 * 批量移入回收站
 *
 * 逐文件复用单条删除版守卫（存在性 / 权限 / 回收站状态）与 batch
 * 结构（状态切换 + reservation 释放 + audit FILE_DELETE 逐文件）；
 * 未通过守卫的项计入 skipped，不中断其余文件。
 *
 * @route POST /api/files/batch-delete
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @returns JSON 响应，包含删除统计与跳过明细
 *
 * @example
 * // 请求体
 * { "ids": ["uuid-1", "uuid-2"] }
 *
 * // 成功响应 (200)
 * {
 *   "success": true,
 *   "deleted": 2,
 *   "skipped": [
 *     { "id": "uuid-3", "reason": "forbidden" }
 *   ]
 * }
 *
 * // ids 为空 (400)
 * { "error": "ids 不能为空" }
 *
 * // 超上限 (400)
 * { "error": "一次最多处理 100 个文件" }
 */
export async function batchDeleteFiles(request: Request, env: Env): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const parsed = await parseBatchFileIds(request)
  if (parsed instanceof Response) return parsed
  const ids = parsed

  const placeholders = ids.map(() => '?').join(',')
  const { results } = await withD1Retry(env.DB)
    .prepare(
      `SELECT id, owner_id, upload_status, deleted_at FROM files WHERE id IN (${placeholders})`
    )
    .bind(...ids)
    .all<Record<string, unknown>>()

  const rowsById = new Map((results || []).map((row) => [String(row.id), row]))
  const now = new Date().toISOString()
  const skipped: Array<{ id: string; reason: SkippedReason }> = []
  let deleted = 0

  for (const fileId of ids) {
    const row = rowsById.get(fileId)
    if (!row) {
      skipped.push(buildSkipped(fileId, 'not_found'))
      continue
    }
    if (isBatchFileForbidden(user, row.owner_id)) {
      skipped.push(buildSkipped(fileId, 'forbidden'))
      continue
    }
    if (row.upload_status === 'deleted' || row.deleted_at) {
      skipped.push(buildSkipped(fileId, 'already_trashed'))
      continue
    }

    // 逐文件 batch：与单条版结构一致，任一失败中断抛出（已处理文件已落库，可重试续跑）
    const batchResults = await withD1Retry(env.DB).batch(
      prepareRecycleFileStatements(env, user, request, fileId, now)
    )
    deleted += Number(batchResults?.[0]?.meta?.changes || 0)
  }

  return jsonResponse({ success: true, deleted, skipped })
}

/**
 * 批量恢复回收站文件
 *
 * 逐文件保留单条恢复版守卫序（存在性 / 权限 / 回收站状态 / 过期 /
 * 远端对象存在性——explicit-provider 与 R2 两路径均不因批量放宽）；
 * 未通过守卫的项计入 skipped（机器码 reason），不中断其余文件。
 *
 * @route POST /api/files/trash/batch-restore
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @returns JSON 响应，包含恢复统计与跳过明细
 *
 * @example
 * // 请求体
 * { "ids": ["uuid-1", "uuid-2"] }
 *
 * // 成功响应 (200)
 * {
 *   "success": true,
 *   "restored": 1,
 *   "skipped": [
 *     { "id": "uuid-2", "reason": "object_missing" }
 *   ]
 * }
 */
export async function batchRestoreFiles(request: Request, env: Env): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const parsed = await parseBatchFileIds(request)
  if (parsed instanceof Response) return parsed
  const ids = parsed

  const placeholders = ids.map(() => '?').join(',')
  const { results } = await withD1Retry(env.DB)
    .prepare(
      `SELECT id, owner_id, r2_key, expires_at, upload_status, deleted_at, config_id
     FROM files WHERE id IN (${placeholders})`
    )
    .bind(...ids)
    .all<Record<string, unknown>>()

  const rowsById = new Map((results || []).map((row) => [String(row.id), row]))
  const now = new Date().toISOString()
  const skipped: Array<{ id: string; reason: SkippedReason }> = []
  let restored = 0

  for (const fileId of ids) {
    const row = rowsById.get(fileId)
    if (!row) {
      skipped.push(buildSkipped(fileId, 'not_found'))
      continue
    }
    if (isBatchFileForbidden(user, row.owner_id)) {
      skipped.push(buildSkipped(fileId, 'forbidden'))
      continue
    }
    if (row.upload_status !== 'deleted' || !row.deleted_at) {
      skipped.push(buildSkipped(fileId, 'not_in_trash'))
      continue
    }

    const expiresAt = new Date(String(row.expires_at)).getTime()
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
      skipped.push(buildSkipped(fileId, 'expired'))
      continue
    }

    const r2Key = String(row.r2_key)
    const explicitProviderConfigId = getExplicitProviderConfigId(row)

    if (explicitProviderConfigId) {
      const provider = await createProvider(env, explicitProviderConfigId)
      if (!provider) {
        skipped.push(buildSkipped(fileId, 'config_missing'))
        continue
      }
      try {
        const exists = await provider.checkExists(r2Key)
        if (!exists) {
          skipped.push(buildSkipped(fileId, 'object_missing'))
          continue
        }
      } catch {
        skipped.push(buildSkipped(fileId, 'check_failed'))
        continue
      }
    } else {
      const loaded = await resolveR2ConfigForKey(env, r2Key)
      if (!loaded) {
        skipped.push(buildSkipped(fileId, 'config_missing'))
        continue
      }
      try {
        const exists = await checkObjectExists(loaded.config, r2Key)
        if (!exists) {
          skipped.push(buildSkipped(fileId, 'object_missing'))
          continue
        }
      } catch {
        skipped.push(buildSkipped(fileId, 'check_failed'))
        continue
      }
    }

    const [restoreResult] = await withD1Retry(env.DB).batch(
      prepareRestoreFileStatements(env, user, request, fileId, now)
    )
    if (restoreResult?.meta?.changes) restored += 1
    else skipped.push(buildSkipped(fileId, 'not_in_trash'))
  }

  return jsonResponse({ success: true, restored, skipped })
}

/**
 * 批量永久删除回收站文件
 *
 * 逐文件复用单条永久删除版守卫与两条路径：explicit-provider 直删
 * （provider.delete 后 release + 删 shares + 删行 + audit，deleted 计数取
 * DELETE files 的 meta.changes）；R2 走 delete_queue（queued 计数取
 * enqueue 的 meta.changes）。任一文件真实失败中断抛出，已处理文件
 * 已落库，未处理文件可重试续跑（与清空回收站一致）。
 *
 * @route POST /api/files/trash/batch-permanent-delete
 * @param request - HTTP 请求对象（需要认证）
 * @param env - Cloudflare Workers 环境变量
 * @returns JSON 响应，包含删除/入队统计与跳过明细
 *
 * @example
 * // 请求体
 * { "ids": ["uuid-1", "uuid-2"] }
 *
 * // 成功响应 (200)
 * {
 *   "success": true,
 *   "deleted": 1,
 *   "queued": 1,
 *   "skipped": []
 * }
 */
export async function batchPermanentDeleteFiles(request: Request, env: Env): Promise<Response> {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)

  const parsed = await parseBatchFileIds(request)
  if (parsed instanceof Response) return parsed
  const ids = parsed

  const placeholders = ids.map(() => '?').join(',')
  const { results } = await withD1Retry(env.DB)
    .prepare(
      `SELECT id, owner_id, r2_key, upload_status, deleted_at, config_id
     FROM files WHERE id IN (${placeholders})`
    )
    .bind(...ids)
    .all<Record<string, unknown>>()

  const rowsById = new Map((results || []).map((row) => [String(row.id), row]))
  const now = new Date().toISOString()
  const skipped: Array<{ id: string; reason: SkippedReason }> = []
  let deleted = 0
  let queued = 0

  for (const fileId of ids) {
    const row = rowsById.get(fileId)
    if (!row) {
      skipped.push(buildSkipped(fileId, 'not_found'))
      continue
    }
    if (isBatchFileForbidden(user, row.owner_id)) {
      skipped.push(buildSkipped(fileId, 'forbidden'))
      continue
    }
    if (row.upload_status !== 'deleted' || !row.deleted_at) {
      skipped.push(buildSkipped(fileId, 'not_in_trash'))
      continue
    }

    const r2Key = String(row.r2_key)
    const explicitProviderConfigId = getExplicitProviderConfigId(row)

    if (explicitProviderConfigId) {
      const provider = await createProvider(env, explicitProviderConfigId)
      if (!provider) {
        skipped.push(buildSkipped(fileId, 'config_missing'))
        continue
      }
      const deletionToken = await claimFileDeletion(env.DB, fileId, r2Key)
      if (!deletionToken) {
        skipped.push(buildSkipped(fileId, 'not_in_trash'))
        continue
      }

      try {
        await provider.delete(r2Key)
      } catch (error) {
        if (!isRemoteObjectMissingError(error)) {
          console.warn('[files] provider delete failed', { fileId, error })
          await prepareEnqueueFileDeletionIfNeeded(env.DB, { id: fileId, r2_key: r2Key }, now).run()
          throw error
        }
      }

      const batchResults = await withD1Retry(env.DB).batch(
        preparePermanentDeleteFileStatements(env, user, request, fileId, now, {
          explicit: true,
          deletionToken,
        })
      )
      deleted += Number(batchResults?.[2]?.meta?.changes || 0)
      continue
    }

    const [queueInsertResult] = await withD1Retry(env.DB).batch(
      preparePermanentDeleteFileStatements(env, user, request, fileId, now, {
        explicit: false,
        r2Key,
      })
    )
    queued += Number(queueInsertResult?.meta?.changes || 0)
  }

  return jsonResponse({ success: true, deleted, queued, skipped })
}
