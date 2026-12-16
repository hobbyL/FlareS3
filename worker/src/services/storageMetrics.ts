import { withD1Retry } from '../utils/db'

/** 个人配额只计有效文件和预留量，全局占用还包括等待清理的对象。 */
export async function getStorageMetrics(db: D1Database, now: Date, userId?: string) {
  const tomorrow = new Date(now)
  tomorrow.setHours(24, 0, 0, 0)
  const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
  const personal = userId !== undefined
  const row = await withD1Retry(db)
    .prepare(
      `WITH usage AS (
    SELECT size, expires_at,
      (upload_status = 'completed' AND deleted_at IS NULL AND expires_at > ?) AS live
    FROM files WHERE upload_status IN ('completed','deleted') ${personal ? 'AND owner_id = ?' : ''}
  )
  SELECT COUNT(CASE WHEN live THEN 1 END) AS totalFiles,
    COALESCE(SUM(CASE WHEN live THEN size ELSE 0 END),0) AS activeBytes,
    COALESCE(SUM(size),0) AS storedBytes,
    COUNT(CASE WHEN live AND expires_at < ? THEN 1 END) AS expiringToday,
    COUNT(CASE WHEN live AND expires_at < ? THEN 1 END) AS expiringThisWeek,
    (SELECT COALESCE(SUM(reserved_bytes),0) FROM upload_reservations
     WHERE status = 'active' ${personal ? 'AND user_id = ?' : ''}) AS reservedBytes
  FROM usage`
    )
    .bind(
      now.toISOString(),
      ...(personal ? [userId] : []),
      tomorrow.toISOString(),
      nextWeek.toISOString(),
      ...(personal ? [userId] : [])
    )
    .first()
  const reservedBytes = Number(row?.reservedBytes || 0)
  const usedSpace = Number((personal ? row?.activeBytes : row?.storedBytes) || 0) + reservedBytes
  return {
    usedSpace,
    reservedBytes,
    totalFiles: Number(row?.totalFiles || 0),
    expiringToday: Number(row?.expiringToday || 0),
    expiringThisWeek: Number(row?.expiringThisWeek || 0),
  }
}
