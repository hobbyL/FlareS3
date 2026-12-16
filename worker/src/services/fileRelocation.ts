import type { Env } from '../config/env'
import { withD1Retry } from '../utils/db'
import { logError } from '../utils/log'
import { type AuditEntry, prepareAuditLogInsert } from './audit'
import type { StorageProvider } from './storage/types'
import { createProvider } from './storage/factory'
import { resolveR2ConfigForKey } from './r2'
import { R2Provider } from './storage/r2-provider'
import { getExplicitProviderConfigId } from './fileStorage'

type Relocation = {
  id: string
  file_id: string
  old_key: string
  new_key: string
  config_id: string | null
  size: number
  uses_copy: number
  phase: 'moving' | 'committed' | 'rollback'
  updated_at: string
}

export async function relocationProvider(env: Env, key: string, configId: string | null) {
  const explicit = getExplicitProviderConfigId({ r2_key: key, config_id: configId })
  if (explicit) return createProvider(env, explicit)
  const loaded = await resolveR2ConfigForKey(env, key)
  return loaded ? new R2Provider(loaded.config) : null
}

async function release(db: D1Database, id: string) {
  await withD1Retry(db).prepare('DELETE FROM file_relocations WHERE id = ?').bind(id).run()
}

async function verifyObject(provider: StorageProvider, key: string, size: number) {
  if ((await provider.getSize(key)) !== size) throw new Error('relocation_size_mismatch')
}

// 两个路径保留到清理完成，恢复时避免覆盖重新出现的原对象。
async function reconcile(db: D1Database, op: Relocation, provider: StorageProvider) {
  if (op.phase === 'committed') {
    if (op.uses_copy) {
      await verifyObject(provider, op.new_key, op.size)
      await provider.delete(op.old_key)
    }
  } else {
    const source = await provider.checkExists(op.old_key)
    const dest = await provider.checkExists(op.new_key)
    if (!source && dest) {
      await verifyObject(provider, op.new_key, op.size)
      await provider.move(op.new_key, op.old_key, { size: op.size })
    } else if (source && dest && op.uses_copy) {
      await verifyObject(provider, op.old_key, op.size)
      await verifyObject(provider, op.new_key, op.size)
      await provider.delete(op.new_key)
    } else if (!source || dest) {
      throw new Error('ambiguous_relocation_objects')
    }
  }
  await release(db, op.id)
}

export async function relocateFile(
  db: D1Database,
  provider: StorageProvider,
  input: {
    fileId: string
    oldKey: string
    newKey: string
    configId: string | null
    size: number
    filename?: string
    audit: AuditEntry
  }
): Promise<'success' | 'conflict' | 'failed' | 'pending'> {
  const { fileId, oldKey, newKey, configId, size, filename, audit } = input
  const sql = withD1Retry(db)
  const op: Relocation = {
    id: crypto.randomUUID(),
    file_id: fileId,
    old_key: oldKey,
    new_key: newKey,
    config_id: configId,
    size,
    uses_copy: provider.copy ? 1 : 0,
    phase: 'moving',
    updated_at: new Date().toISOString(),
  }
  const guard = "id = ? AND upload_status = 'completed' AND deleted_at IS NULL AND r2_key = ?"
  const reservation = await sql
    .prepare(
      `INSERT OR IGNORE INTO file_relocations
    (id,file_id,old_key,new_key,config_id,size,uses_copy,phase,updated_at)
    SELECT ?,id,r2_key,?,?,?,?,'moving',? FROM files WHERE ${guard}
    AND NOT EXISTS (SELECT 1 FROM files WHERE r2_key = ?)
    AND NOT EXISTS (SELECT 1 FROM file_relocations WHERE old_key = ? OR new_key = ?)`
    )
    .bind(
      op.id,
      newKey,
      configId,
      size,
      op.uses_copy,
      op.updated_at,
      fileId,
      oldKey,
      newKey,
      newKey,
      oldKey
    )
    .run()
  if (!reservation.meta.changes) return 'conflict'

  try {
    if (provider.copy) {
      await provider.copy(oldKey, newKey, { size })
      await verifyObject(provider, newKey, size)
    } else await provider.move(oldKey, newKey, { size })
  } catch (error) {
    // MOVE 报错也可能已在上游生效，结果不确定时保留记录供后续恢复。
    try {
      if (!(await provider.checkExists(newKey))) await release(db, op.id)
    } catch (probeError) {
      logError('files.relocation.probe', probeError, { fileId, operationId: op.id })
    }
    throw error
  }

  const condition =
    guard + " AND EXISTS (SELECT 1 FROM file_relocations WHERE id = ? AND phase = 'moving')"
  const params = [fileId, oldKey, op.id]
  const now = new Date().toISOString()
  let committed = false
  let failed = false
  try {
    const [, update] = await sql.batch([
      prepareAuditLogInsert(db, audit, now, {
        sql: `EXISTS (SELECT 1 FROM files WHERE ${condition})`,
        params,
      }),
      sql
        .prepare(
          `UPDATE files SET ${filename ? 'filename = ?, ' : ''}r2_key = ? WHERE ${condition}`
        )
        .bind(...(filename ? [filename] : []), newKey, ...params),
      sql
        .prepare(
          `UPDATE file_relocations SET phase = 'committed', updated_at = ?
        WHERE id = ? AND phase = 'moving' AND EXISTS (SELECT 1 FROM files WHERE id = ? AND r2_key = ?)`
        )
        .bind(now, op.id, fileId, newKey),
    ])
    committed = !!update.meta.changes
  } catch (error) {
    failed = true
    logError('files.relocation.commit', error, { fileId, operationId: op.id })
  }

  try {
    if (!committed) {
      // 抢先切换到回滚阶段，阻止超时的提交在补偿开始后生效。
      const current = await sql
        .prepare(
          `UPDATE file_relocations
        SET phase = CASE WHEN phase = 'moving' THEN 'rollback' ELSE phase END, updated_at = ?
        WHERE id = ? RETURNING phase`
        )
        .bind(now, op.id)
        .first<string>('phase')
      if (!current) return 'pending'
      committed = current === 'committed'
    }
    await reconcile(db, { ...op, phase: committed ? 'committed' : 'rollback' }, provider)
  } catch (error) {
    logError('files.relocation.recovery_pending', error, { fileId, operationId: op.id })
    if (!committed) return 'pending'
  }
  return committed ? 'success' : failed ? 'failed' : 'conflict'
}

export async function recoverRelocations(env: Env) {
  const db = withD1Retry(env.DB)
  const cutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { results } = await db
    .prepare('SELECT * FROM file_relocations WHERE updated_at < ? ORDER BY updated_at LIMIT 20')
    .bind(cutoff)
    .all<Relocation>()
  let succeeded = 0
  let processed = 0
  for (const op of results) {
    processed++
    try {
      const claim = await db
        .prepare(
          `UPDATE file_relocations
        SET phase = CASE WHEN phase = 'moving' THEN 'rollback' ELSE phase END, updated_at = ?
        WHERE id = ? AND updated_at = ?`
        )
        .bind(new Date().toISOString(), op.id, op.updated_at)
        .run()
      if (!claim.meta.changes) {
        processed--
        continue
      }
      const provider = await relocationProvider(env, op.old_key, op.config_id)
      if (!provider) throw new Error('storage_config_unavailable')
      await reconcile(env.DB, op, provider)
      succeeded++
    } catch (error) {
      logError('files.relocation.retry', error, { operationId: op.id, fileId: op.file_id })
    }
  }
  return { processed, succeeded }
}
