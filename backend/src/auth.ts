import type { FastifyRequest } from 'fastify'
import { supabase } from './supabase.js'

export type Role = 'lecturer' | 'student'

export type CurrentUser = {
  id: string
  role: Role
  displayName: string
  apiId: number
  username: string
}

function unauthorized(message = 'Authentication required'): never {
  const error = new Error(message)
  ;(error as Error & { statusCode: number }).statusCode = 401
  throw error
}

export async function currentUser(request: FastifyRequest): Promise<CurrentUser> {
  const header = request.headers.authorization
  const cookie = request.cookies?.openbook_session
  const token = header?.startsWith('Bearer ') ? header.slice(7) : cookie
  if (!token) unauthorized()

  const { data: auth, error: authError } = await supabase.auth.getUser(token)
  if (authError || !auth.user) unauthorized('Invalid or expired session')

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('api_id, role, display_name, username')
    .eq('id', auth.user.id)
    .maybeSingle()
  if (profileError || !profile) unauthorized('User profile is not configured')
  if (profile.role !== 'lecturer' && profile.role !== 'student') unauthorized('Invalid user role')

  return { id: auth.user.id, role: profile.role, displayName: profile.display_name, apiId: profile.api_id, username: profile.username }
}

export function requireRole(user: CurrentUser, role: Role): void {
  if (user.role !== role) {
    const error = new Error('You do not have permission for this action')
    ;(error as Error & { statusCode: number }).statusCode = 403
    throw error
  }
}
