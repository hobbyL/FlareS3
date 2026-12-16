import { withD1Retry } from '../utils/db'
import { escapeLike } from '../utils/escapeLike'
import type { Env } from '../config/env'
import type { AuthUser } from '../middleware/authSession'
import { logWarn } from '../utils/log'
import { measureRouteStep, type RouteTimingEntry } from '../utils/routeTiming'

export type ShareRecordType = 'file' | 'text' | 'text_one_time' | 'folder'
export type ShareRecordStatus = 'active' | 'expired' | 'exhausted' | 'consumed'
export type ShareSortBy = 'updated_at' | 'expires_at'
export type ShareSortOrder = 'asc' | 'desc'

export type ShareListItem = {
  type: ShareRecordType
  resource_id: string
  resource_name: string
  /** folder 分享的挂载点名称（其余类型为 null） */
  config_name: string | null
  owner_id: string
  owner_username: string
  share_code: string
  share_url: string
  status: ShareRecordStatus
  views: number | null
  max_views: number | null
  has_password: boolean
  expires_at: string | null
  consumed_at: string | null
  created_at: string
  updated_at: string
}

type ShareListFilters = {
  page: number
  limit: number
  type: string
  status: string
  sort_by: string
  sort_order: string
  owner_id: string
  q: string
  expires_from: string
  expires_to: string
}

/** 分享列表只支持按 expires_at 过滤；该哨兵表示「永不过期」，不参与范围过滤。 */
const NEVER_EXPIRES_AT_ISO = '9999-12-31T23:59:59.999Z'

function normalizeText(value: unknown): string {
  return String(value ?? '').trim()
}

function normalizeNullableText(value: unknown): string | null {
  const normalized = normalizeText(value)
  return normalized || null
}

function normalizeNumber(value: unknown): number {
  const num = Number(value ?? 0)
  return Number.isFinite(num) ? num : 0
}

function toNullableTime(value: unknown): number | null {
  const text = normalizeText(value)
  if (!text) return null
  const time = new Date(text).getTime()
  return Number.isFinite(time) ? time : null
}

function normalizeShareSortBy(value: unknown): ShareSortBy {
  return normalizeText(value) === 'expires_at' ? 'expires_at' : 'updated_at'
}

function normalizeShareSortOrder(value: unknown): ShareSortOrder {
  return normalizeText(value) === 'asc' ? 'asc' : 'desc'
}

const sources = [
  {
    type: 'file',
    id: 's.file_id',
    name: 'f.filename',
    from: 'file_shares s JOIN files f ON f.id = s.file_id AND f.deleted_at IS NULL',
  },
  {
    type: 'text',
    id: 's.text_id',
    name: 't.title',
    from: 'text_shares s JOIN texts t ON t.id = s.text_id AND t.deleted_at IS NULL',
  },
  {
    type: 'text_one_time',
    id: 's.text_id',
    name: 't.title',
    from: 'text_one_time_shares s JOIN texts t ON t.id = s.text_id AND t.deleted_at IS NULL',
  },
  {
    type: 'folder',
    id: 's.id',
    name: 's.prefix',
    from: `folder_shares s
   LEFT JOIN r2_configs rc ON rc.id = s.config_id
   LEFT JOIN webdav_configs wc ON wc.id = s.config_id`,
  },
] as const

function projectShare(source: (typeof sources)[number]) {
  const oneTime = source.type === 'text_one_time'
  return `SELECT '${source.type}' AS type, ${source.id} AS resource_id, ${source.name} AS resource_name,
   ${source.type === 'folder' ? 'COALESCE(rc.name,wc.name)' : 'NULL'} AS config_name,
   s.owner_id, u.username AS owner_username, s.share_code, s.created_at, s.updated_at, s.expires_at,
   ${oneTime ? 's.consumed_at' : 'NULL'} AS consumed_at,
   ${oneTime ? 'NULL' : 's.views'} AS views, ${oneTime ? 'NULL' : 's.max_views'} AS max_views,
   ${oneTime ? '0' : "COALESCE(TRIM(s.password_hash),'') <> ''"} AS has_password
 FROM ${source.from} JOIN users u ON u.id = s.owner_id AND u.status = 'active'`
}

function classifiedSharesSql(tables: ReadonlyArray<(typeof sources)[number]>) {
  return `WITH resources AS (${tables.map(projectShare).join(' UNION ALL ')}),
      classified AS (
        SELECT *, julianday(NULLIF(expires_at, '${NEVER_EXPIRES_AT_ISO}')) AS expiry,
        CASE WHEN TRIM(consumed_at) <> '' THEN 'consumed'
             WHEN julianday(expires_at) <= julianday(?) THEN 'expired'
             WHEN max_views > 0 AND views >= max_views THEN 'exhausted'
             ELSE 'active' END AS status FROM resources
      )`
}

export async function getShareOverviewMetrics(db: D1Database, nowIso: string) {
  const row = await withD1Retry(db)
    .prepare(
      `${classifiedSharesSql(sources)}
   SELECT COUNT(CASE WHEN status = 'active' THEN 1 END) AS activeShares,
          COUNT(CASE WHEN status = 'expired' THEN 1 END) AS expiredShares,
          COUNT(CASE WHEN status = 'exhausted' THEN 1 END) AS exhaustedShares,
          COUNT(CASE WHEN status = 'consumed' THEN 1 END) AS consumedShares FROM classified`
    )
    .bind(nowIso)
    .first()
  return {
    activeShares: normalizeNumber(row?.activeShares),
    expiredShares: normalizeNumber(row?.expiredShares),
    exhaustedShares: normalizeNumber(row?.exhaustedShares),
    consumedShares: normalizeNumber(row?.consumedShares),
  }
}

function toShareItem(row: Record<string, unknown>): ShareListItem {
  const type = row.type as ShareRecordType
  const shareCode = normalizeText(row.share_code)
  const prefix = type === 'text' ? 't' : type === 'text_one_time' ? 's' : 'f'
  return {
    type,
    resource_id: normalizeText(row.resource_id),
    resource_name: normalizeText(row.resource_name),
    config_name: normalizeNullableText(row.config_name),
    owner_id: normalizeText(row.owner_id),
    owner_username: normalizeText(row.owner_username),
    share_code: shareCode,
    share_url: `/${prefix}/${shareCode}`,
    status: row.status as ShareRecordStatus,
    views: type === 'text_one_time' ? null : normalizeNumber(row.views),
    max_views: type === 'text_one_time' ? null : normalizeNumber(row.max_views),
    has_password: Boolean(row.has_password),
    expires_at: normalizeNullableText(row.expires_at),
    consumed_at: normalizeNullableText(row.consumed_at),
    created_at: normalizeText(row.created_at),
    updated_at: normalizeText(row.updated_at),
  }
}

export async function listShareItems(
  env: Env,
  user: AuthUser,
  filters: ShareListFilters,
  timings: RouteTimingEntry[] = []
): Promise<{ items: ShareListItem[]; total: number }> {
  const effectiveOwnerId = user.role === 'admin' ? normalizeText(filters.owner_id) : user.id

  const conditions: string[] = []
  const params: unknown[] = [new Date().toISOString()]
  if (effectiveOwnerId || user.role !== 'admin') {
    conditions.push('owner_id = ?')
    params.push(effectiveOwnerId)
  }
  const status = normalizeText(filters.status)
  if (status) {
    conditions.push('status = ?')
    params.push(status)
  }
  const query = normalizeText(filters.q).toLowerCase()
  if (query) {
    const columns = ['share_code', 'resource_name']
    if (user.role === 'admin') columns.push('owner_username', 'owner_id')
    conditions.push(
      '(' + columns.map((column) => `LOWER(${column}) LIKE ? ESCAPE '\\'`).join(' OR ') + ')'
    )
    params.push(...columns.map(() => `%${escapeLike(query)}%`))
  }
  const from = toNullableTime(filters.expires_from)
  const to = toNullableTime(filters.expires_to)
  if (from !== null) {
    conditions.push('expiry >= julianday(?)')
    params.push(new Date(from).toISOString())
  }
  if (to !== null) {
    conditions.push('expiry < julianday(?)')
    params.push(new Date(to).toISOString())
  }
  const type = normalizeText(filters.type)
  const selected = sources.filter((source) => !type || source.type === type)
  const direction = normalizeShareSortOrder(filters.sort_order) === 'asc' ? 'ASC' : 'DESC'
  const sort =
    normalizeShareSortBy(filters.sort_by) === 'expires_at'
      ? `expiry IS NULL, expiry ${direction}, julianday(updated_at) DESC`
      : `julianday(updated_at) ${direction}`
  const order = `${sort}, type ASC, resource_id ASC`
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const offset = (filters.page - 1) * filters.limit

  // 同一快照内统计和分页，页码越界时也通过左连接取回总数。
  async function fetchRows(tables: typeof selected) {
    if (!tables.length) return []
    const sql = `${classifiedSharesSql(tables)}, filtered AS (SELECT * FROM classified ${where}),
      page AS (SELECT * FROM filtered ORDER BY ${order} LIMIT ? OFFSET ?)
      SELECT page.*, counts.total FROM (SELECT COUNT(*) AS total FROM filtered) counts
      LEFT JOIN page ON 1 ORDER BY ${order}`
    const { results } = await withD1Retry(env.DB)
      .prepare(sql)
      .bind(...params, filters.limit, offset)
      .all()
    return results
  }
  const rows = await measureRouteStep(timings, 'shareRows', async () => {
    try {
      return await fetchRows(selected)
    } catch (error) {
      if (!/no such table: (?:folder_shares|webdav_configs|r2_configs)\b/i.test(String(error)))
        throw error
      logWarn('share.folder.list.failed', { error: String(error) })
      return fetchRows(selected.filter((s) => s.type !== 'folder'))
    }
  })
  return {
    items: rows.filter((row) => row.type).map(toShareItem),
    total: normalizeNumber(rows[0]?.total),
  }
}
