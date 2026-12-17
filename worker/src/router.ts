import { Router } from 'itty-router'
import type { Env } from './config/env'
import { requireAuth, requireAdmin } from './middleware/roleGuard'

type RouteHandler = (request: Request, env: Env) => Response | Promise<Response>

function withAuth(handler: RouteHandler): RouteHandler {
  return (request, env) => {
    const auth = requireAuth(request)
    if (auth) return auth
    return handler(request, env)
  }
}

function withAdmin(handler: RouteHandler): RouteHandler {
  return (request, env) => {
    const auth = requireAdmin(request)
    if (auth) return auth
    return handler(request, env)
  }
}

/**
 * 惰性加载路由模块：首次请求才 dynamic import，成功后缓存复用。
 *
 * 导出仅供注入式单元测试验证失败自愈行为。
 */
export function lazyRoute<TModule>(
  loadModule: () => Promise<TModule>,
  handler: (module: TModule, request: Request, env: Env) => Response | Promise<Response>
): RouteHandler {
  let modulePromise: Promise<TModule> | undefined
  return async (request, env) => {
    if (!modulePromise) {
      const pending = loadModule()
      modulePromise = pending
      // 失败自愈：rejected promise 若被永久缓存，一次瞬时 import 失败会让该路由
      // 在 isolate 生命周期内持续 500。失败时清空缓存让下次请求重试加载；
      // 这里只清理不吞异常，当前请求仍按失败处理（由上层兜底为 500）
      pending.catch(() => {
        if (modulePromise === pending) {
          modulePromise = undefined
        }
      })
    }
    const module = await modulePromise
    return handler(module, request, env)
  }
}

export const router = Router()

// ── Auth ──
router.post(
  '/api/auth/login',
  lazyRoute(
    () => import('./routes/auth'),
    (module, request, env) => module.login(request, env)
  )
)
router.post(
  '/api/auth/logout',
  lazyRoute(
    () => import('./routes/auth'),
    (module, request, env) => module.logout(request, env)
  )
)
router.post(
  '/api/auth/revoke-all',
  withAuth(
    lazyRoute(
      () => import('./routes/auth'),
      (module, request, env) => module.revokeAllCredentials(request, env)
    )
  )
)
router.post(
  '/api/auth/change-password',
  withAuth(
    lazyRoute(
      () => import('./routes/auth'),
      (module, request, env) => module.changePassword(request, env)
    )
  )
)
router.get(
  '/api/auth/status',
  withAuth(
    lazyRoute(
      () => import('./routes/authStatus'),
      (module, request) => module.status(request)
    )
  )
)
router.get(
  '/api/auth/sessions',
  withAuth(
    lazyRoute(
      () => import('./routes/auth'),
      (module, request, env) => module.listSessions(request, env)
    )
  )
)
router.post(
  '/api/auth/sessions/revoke-others',
  withAuth(
    lazyRoute(
      () => import('./routes/auth'),
      (module, request, env) => module.revokeOtherSessions(request, env)
    )
  )
)
router.delete(
  '/api/auth/sessions/:id',
  withAuth(
    lazyRoute(
      () => import('./routes/auth'),
      (module, request, env) => module.revokeSession(request, env, (request as any).params.id)
    )
  )
)

// ── Users ──
router.get(
  '/api/users',
  withAdmin(
    lazyRoute(
      () => import('./routes/users'),
      (module, request, env) => module.listUsers(request, env)
    )
  )
)
router.post(
  '/api/users',
  withAdmin(
    lazyRoute(
      () => import('./routes/users'),
      (module, request, env) => module.createUser(request, env)
    )
  )
)
router.patch(
  '/api/users/:id',
  withAdmin(
    lazyRoute(
      () => import('./routes/users'),
      (module, request, env) => module.updateUser(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/users/:id/reset-password',
  withAdmin(
    lazyRoute(
      () => import('./routes/users'),
      (module, request, env) => module.resetPassword(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/users/:id',
  withAdmin(
    lazyRoute(
      () => import('./routes/users'),
      (module, request, env) => module.deleteUser(request, env, (request as any).params.id)
    )
  )
)

// ── Setup ──
router.get(
  '/api/setup/status',
  withAdmin(
    lazyRoute(
      () => import('./routes/setup'),
      (module, request, env) => module.status(request, env)
    )
  )
)
router.post(
  '/api/setup/config',
  withAdmin(
    lazyRoute(
      () => import('./routes/setup'),
      (module, request, env) => module.saveConfig(request, env)
    )
  )
)
router.post(
  '/api/setup/test',
  withAdmin(
    lazyRoute(
      () => import('./routes/setup'),
      (module, request) => module.testConfig(request)
    )
  )
)

// ── Storage configs ──
router.get(
  '/api/storage/configs',
  withAdmin(
    lazyRoute(
      () => import('./routes/storageConfigs'),
      (module, request, env) => module.listAllConfigs(request, env)
    )
  )
)
router.get(
  '/api/storage/configs/:id/secrets',
  withAdmin(
    lazyRoute(
      () => import('./routes/storageConfigs'),
      (module, request, env) => module.getConfigSecrets(request, env, (request as any).params.id)
    )
  )
)
router.get(
  '/api/storage/configs/:id/secrets/reveal',
  withAdmin(
    lazyRoute(
      () => import('./routes/storageConfigs'),
      (module, request, env) => module.revealConfigSecrets(request, env, (request as any).params.id)
    )
  )
)

// ── R2 configs ──
router.get(
  '/api/r2/options',
  withAuth(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.listOptions(request, env)
    )
  )
)
router.get(
  '/api/r2/configs',
  withAdmin(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.listConfigs(request, env)
    )
  )
)
router.post(
  '/api/r2/configs',
  withAdmin(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.createConfig(request, env)
    )
  )
)
router.patch(
  '/api/r2/configs/:id',
  withAdmin(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.updateConfig(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/r2/configs/:id',
  withAdmin(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.deleteConfig(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/r2/configs/:id/test',
  withAdmin(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.testById(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/r2/default',
  withAdmin(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.setDefault(request, env)
    )
  )
)
router.post(
  '/api/r2/legacy-files',
  withAdmin(
    lazyRoute(
      () => import('./routes/r2Configs'),
      (module, request, env) => module.setLegacyFiles(request, env)
    )
  )
)

// ── WebDAV configs ──
router.get(
  '/api/webdav/configs',
  withAdmin(
    lazyRoute(
      () => import('./routes/webdavConfigs'),
      (module, request, env) => module.listConfigs(request, env)
    )
  )
)
router.post(
  '/api/webdav/configs',
  withAdmin(
    lazyRoute(
      () => import('./routes/webdavConfigs'),
      (module, request, env) => module.createConfig(request, env)
    )
  )
)
router.patch(
  '/api/webdav/configs/:id',
  withAdmin(
    lazyRoute(
      () => import('./routes/webdavConfigs'),
      (module, request, env) => module.updateConfig(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/webdav/configs/:id',
  withAdmin(
    lazyRoute(
      () => import('./routes/webdavConfigs'),
      (module, request, env) => module.deleteConfig(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/webdav/configs/:id/test',
  withAdmin(
    lazyRoute(
      () => import('./routes/webdavConfigs'),
      (module, request, env) => module.testById(request, env, (request as any).params.id)
    )
  )
)

// ── Upload ──
router.post(
  '/api/upload/presign',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.presignUpload(request, env)
    )
  )
)
router.post(
  '/api/upload/confirm',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.confirmUpload(request, env)
    )
  )
)
router.post(
  '/api/upload/multipart/init',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.initMultipart(request, env)
    )
  )
)
router.post(
  '/api/upload/multipart/presign',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.presignMultipart(request, env)
    )
  )
)
router.get(
  '/api/upload/multipart/parts',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.getMultipartParts(request, env)
    )
  )
)
router.post(
  '/api/upload/multipart/complete',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.completeMultipart(request, env)
    )
  )
)
router.post(
  '/api/upload/multipart/abort',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.abortMultipart(request, env)
    )
  )
)
router.post(
  '/api/upload/server',
  withAuth(
    lazyRoute(
      () => import('./routes/upload'),
      (module, request, env) => module.serverUpload(request, env)
    )
  )
)

// ── Public chat ──
router.get(
  '/api/chat/messages',
  withAuth(
    lazyRoute(
      () => import('./routes/chat'),
      (module, request, env) => module.listMessages(request, env)
    )
  )
)
router.get(
  '/api/chat/ws',
  withAuth(
    lazyRoute(
      () => import('./routes/chat'),
      (module, request, env) => module.connectWebSocket(request, env)
    )
  )
)

// ── Files ──
router.get(
  '/api/files',
  withAuth(
    lazyRoute(
      () => import('./routes/fileListing'),
      (module, request, env) => module.listFiles(request, env)
    )
  )
)
// 具体子路径 /dirs 必须在 /api/files/:id 等通配前注册（itty-router 顺序匹配）
router.get(
  '/api/files/dirs',
  withAuth(
    lazyRoute(
      () => import('./routes/fileListing'),
      (module, request, env) => module.listFileDirs(request, env)
    )
  )
)
router.post(
  '/api/files/dirs',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.createFileDir(request, env)
    )
  )
)
router.delete(
  '/api/files/dirs',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.deleteFileDir(request, env)
    )
  )
)
router.get(
  '/api/files/trash',
  withAuth(
    lazyRoute(
      () => import('./routes/fileListing'),
      (module, request, env) => module.listTrashFiles(request, env)
    )
  )
)
router.delete(
  '/api/files/trash/permanent',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.permanentlyDeleteTrashFiles(request, env)
    )
  )
)
router.post(
  '/api/files/trash/batch-restore',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.batchRestoreFiles(request, env)
    )
  )
)
router.post(
  '/api/files/trash/batch-permanent-delete',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.batchPermanentDeleteFiles(request, env)
    )
  )
)
router.post(
  '/api/files/batch-delete',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.batchDeleteFiles(request, env)
    )
  )
)
router.delete(
  '/api/files/:id',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.deleteFile(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/files/:id/restore',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.restoreFile(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/files/:id/rename',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.renameFile(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/files/:id/move',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.moveFile(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/files/:id/permanent',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) =>
        module.permanentlyDeleteFile(request, env, (request as any).params.id)
    )
  )
)
router.get(
  '/api/files/:id/preview',
  withAuth(
    lazyRoute(
      () => import('./routes/files'),
      (module, request, env) => module.previewFile(request, env, (request as any).params.id)
    )
  )
)
router.get(
  '/api/files/:id/download',
  lazyRoute(
    () => import('./routes/files'),
    (module, request, env) => module.downloadFile(request, env, (request as any).params.id)
  )
)

// ── Mount ──
router.get(
  '/api/mount/objects',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.listMountedObjects(request, env)
    )
  )
)
router.get(
  '/api/mount/download',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.downloadMountedObject(request, env)
    )
  )
)
router.get(
  '/api/mount/preview',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.previewMountedObject(request, env)
    )
  )
)
router.delete(
  '/api/mount/object',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.deleteMountedObject(request, env)
    )
  )
)
router.post(
  '/api/mount/upload',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.uploadMountedObject(request, env)
    )
  )
)
router.post(
  '/api/mount/folder',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.createMountedFolder(request, env)
    )
  )
)
router.post(
  '/api/mount/move',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.moveMountedObject(request, env)
    )
  )
)
router.post(
  '/api/mount/cross-config-copy',
  withAdmin(
    lazyRoute(
      () => import('./routes/mount'),
      (module, request, env) => module.crossConfigCopyObject(request, env)
    )
  )
)
router.post(
  '/api/mount/folder-share',
  withAdmin(
    lazyRoute(
      () => import('./routes/folderShares'),
      (module, request, env) => module.createFolderShare(request, env)
    )
  )
)
router.get(
  '/api/mount/folder-share',
  withAuth(
    lazyRoute(
      () => import('./routes/folderShares'),
      (module, request, env) => module.getFolderShare(request, env)
    )
  )
)
router.delete(
  '/api/mount/folder-share',
  withAuth(
    lazyRoute(
      () => import('./routes/folderShares'),
      (module, request, env) => module.deleteFolderShare(request, env)
    )
  )
)

// ── File shares ──
router.get(
  '/api/files/:id/share',
  withAuth(
    lazyRoute(
      () => import('./routes/fileShares'),
      (module, request, env) => module.getFileShare(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/files/:id/share',
  withAuth(
    lazyRoute(
      () => import('./routes/fileShares'),
      (module, request, env) => module.upsertFileShare(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/files/:id/share',
  withAuth(
    lazyRoute(
      () => import('./routes/fileShares'),
      (module, request, env) => module.deleteFileShare(request, env, (request as any).params.id)
    )
  )
)

// ── Shares ──
router.get(
  '/api/shares',
  withAuth(
    lazyRoute(
      () => import('./routes/shares'),
      (module, request, env) => module.listShares(request, env)
    )
  )
)
router.get(
  '/api/shares/:shareType/:shareId/accesses',
  withAuth(
    lazyRoute(
      () => import('./routes/shares'),
      (module, request, env) =>
        module.listShareAccesses(
          request,
          env,
          (request as any).params.shareType,
          (request as any).params.shareId
        )
    )
  )
)

// ── Stats ──
router.get(
  '/api/stats',
  withAuth(
    lazyRoute(
      () => import('./routes/stats'),
      (module, request, env) => module.getStats(request, env)
    )
  )
)

// ── Search ──
router.get(
  '/api/search',
  withAuth(
    lazyRoute(
      () => import('./routes/search'),
      (module, request, env) => module.globalSearch(request, env)
    )
  )
)

// ── Account-level resource shares ──
router.get(
  '/api/share-recipients',
  withAuth(
    lazyRoute(
      () => import('./routes/userResourceShares'),
      (module, request, env) => module.searchShareRecipients(request, env)
    )
  )
)
router.get(
  '/api/user-shares/:resourceType/:resourceId',
  withAuth(
    lazyRoute(
      () => import('./routes/userResourceShares'),
      (module, request, env) =>
        module.listUserShares(
          request,
          env,
          (request as any).params.resourceType,
          (request as any).params.resourceId
        )
    )
  )
)
router.post(
  '/api/user-shares/:resourceType/:resourceId',
  withAuth(
    lazyRoute(
      () => import('./routes/userResourceShares'),
      (module, request, env) =>
        module.addUserShares(
          request,
          env,
          (request as any).params.resourceType,
          (request as any).params.resourceId
        )
    )
  )
)
router.delete(
  '/api/user-shares/:resourceType/:resourceId/:recipientId',
  withAuth(
    lazyRoute(
      () => import('./routes/userResourceShares'),
      (module, request, env) =>
        module.revokeUserShare(
          request,
          env,
          (request as any).params.resourceType,
          (request as any).params.resourceId,
          (request as any).params.recipientId
        )
    )
  )
)

// ── API Tokens ──
router.get(
  '/api/tokens',
  withAuth(
    lazyRoute(
      () => import('./routes/apiTokens'),
      (module, request, env) => module.listTokens(request, env)
    )
  )
)
router.post(
  '/api/tokens',
  withAuth(
    lazyRoute(
      () => import('./routes/apiTokens'),
      (module, request, env) => module.createToken(request, env)
    )
  )
)
router.delete(
  '/api/tokens/:id',
  withAuth(
    lazyRoute(
      () => import('./routes/apiTokens'),
      (module, request, env) => module.revokeToken(request, env, (request as any).params.id)
    )
  )
)

// ── Admin ──
router.get(
  '/api/admin/overview',
  withAdmin(
    lazyRoute(
      () => import('./routes/adminOverview'),
      (module, request, env) => module.getAdminOverview(request, env)
    )
  )
)
router.get(
  '/api/admin/job-runs',
  withAdmin(
    lazyRoute(
      () => import('./routes/adminJobRuns'),
      (module, request, env) => module.listAdminJobRuns(request, env)
    )
  )
)
router.post(
  '/api/admin/jobs/:name/run',
  withAdmin(
    lazyRoute(
      () => import('./routes/adminJobs'),
      (module, request, env) => module.runAdminJob(request, env, (request as any).params.name)
    )
  )
)

// ── Audit ──
router.get(
  '/api/audit',
  withAdmin(
    lazyRoute(
      () => import('./routes/audit'),
      (module, request, env) => module.listAudit(request, env)
    )
  )
)
router.delete(
  '/api/audit/:id',
  withAdmin(
    lazyRoute(
      () => import('./routes/audit'),
      (module, request, env) => module.deleteAudit(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/audit/batch-delete',
  withAdmin(
    lazyRoute(
      () => import('./routes/audit'),
      (module, request, env) => module.batchDeleteAudit(request, env)
    )
  )
)

// ── Texts ──
router.get(
  '/api/texts',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.listTexts(request, env)
    )
  )
)
router.post(
  '/api/texts',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.createText(request, env)
    )
  )
)
router.get(
  '/api/texts/trash',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.listTrashTexts(request, env)
    )
  )
)
router.delete(
  '/api/texts/trash/permanent',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.permanentlyDeleteTrashTexts(request, env)
    )
  )
)
router.get(
  '/api/texts/:id',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.getText(request, env, (request as any).params.id)
    )
  )
)
router.patch(
  '/api/texts/:id',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.updateText(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/texts/:id',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.deleteText(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/texts/:id/restore',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) => module.restoreText(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/texts/:id/permanent',
  withAuth(
    lazyRoute(
      () => import('./routes/texts'),
      (module, request, env) =>
        module.permanentlyDeleteText(request, env, (request as any).params.id)
    )
  )
)

// ── Text shares ──
router.get(
  '/api/texts/:id/share',
  withAuth(
    lazyRoute(
      () => import('./routes/textShares'),
      (module, request, env) => module.getTextShare(request, env, (request as any).params.id)
    )
  )
)
router.post(
  '/api/texts/:id/share',
  withAuth(
    lazyRoute(
      () => import('./routes/textShares'),
      (module, request, env) => module.upsertTextShare(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/texts/:id/share',
  withAuth(
    lazyRoute(
      () => import('./routes/textShares'),
      (module, request, env) => module.deleteTextShare(request, env, (request as any).params.id)
    )
  )
)

// ── Text one-time shares ──
router.post(
  '/api/texts/:id/one-time-share',
  withAuth(
    lazyRoute(
      () => import('./routes/textOneTimeShares'),
      (module, request, env) =>
        module.createTextOneTimeShare(request, env, (request as any).params.id)
    )
  )
)
router.delete(
  '/api/texts/:id/one-time-share',
  withAuth(
    lazyRoute(
      () => import('./routes/textOneTimeShares'),
      (module, request, env) =>
        module.deleteTextOneTimeShare(request, env, (request as any).params.id)
    )
  )
)

// ── Public share pages ──
router.get(
  '/s/:code',
  lazyRoute(
    () => import('./routes/shortlink'),
    (module, request, env) => module.shortlink(request, env, (request as any).params.code)
  )
)
router.post(
  '/s/:code',
  lazyRoute(
    () => import('./routes/shortlink'),
    (module, request, env) => module.shortlink(request, env, (request as any).params.code)
  )
)
router.get(
  '/t/:code',
  lazyRoute(
    () => import('./routes/textShares'),
    (module, request, env) => module.viewTextShare(request, env, (request as any).params.code)
  )
)
router.post(
  '/t/:code',
  lazyRoute(
    () => import('./routes/textShares'),
    (module, request, env) => module.viewTextShare(request, env, (request as any).params.code)
  )
)
router.get(
  '/f/:code',
  lazyRoute(
    () => import('./routes/fileShares'),
    (module, request, env) => module.viewFileShare(request, env, (request as any).params.code)
  )
)
router.post(
  '/f/:code',
  lazyRoute(
    () => import('./routes/fileShares'),
    (module, request, env) => module.viewFileShare(request, env, (request as any).params.code)
  )
)

// ── Catch-all ──
router.all('*', () => new Response('Not Found', { status: 404 }))
