import type { Env } from '../config/env'
import { recoverRelocations } from '../services/fileRelocation'
import { buildJobResult } from '../services/jobRuns'

export async function recoverFileRelocations(env: Env) {
  const start = Date.now()
  const { processed, succeeded } = await recoverRelocations(env)
  const failed = processed - succeeded
  return buildJobResult('recoverRelocations', start, {
    status: failed ? (succeeded ? 'partial' : 'failed') : 'success',
    processed,
    succeeded,
    failed,
    details: {},
  })
}
