import type { AuthUser } from '../middleware/authSession'
import { jsonResponse } from '../utils/response'

/**
 * 获取当前登录状态和最小用户资料。
 *
 * @route GET /api/auth/status
 * @param request - HTTP 请求对象，认证中间件会在其上附加当前用户
 * @returns 已认证时返回用户资料，未认证时返回 401
 */
export async function status(request: Request): Promise<Response> {
  const req = request as Request & { user?: AuthUser }
  if (!req.user) {
    return jsonResponse({ authenticated: false }, 401)
  }

  return jsonResponse({
    authenticated: true,
    user: {
      id: req.user.id,
      username: req.user.username,
      role: req.user.role,
      status: req.user.status,
    },
  })
}
