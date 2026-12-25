import { unwrap } from './services'
import { supabase } from './supabaseClient'

export interface TeamRole {
  code: string
  name_en: string
  name_ar: string
  permissions: string[]
}
export interface TeamMember {
  id: string
  user_id: string
  full_name: string
  email: string
  mobile: string | null
  role_code: string
  role_name_en: string
  role_name_ar: string
  branch_ids: string[] | null
  status: 'active' | 'suspended'
  created_at: string
  is_me: boolean
  manageable: boolean
}
export interface TeamInvitation {
  id: string
  email: string
  role_code: string
  role_name_en: string
  role_name_ar: string
  branch_ids: string[] | null
  expires_at: string
  created_at: string
}
export interface TeamOverview {
  limit: number | null
  used: number
  members: TeamMember[]
  invitations: TeamInvitation[]
  roles: TeamRole[]
}

/** Address a new staff member opens (after signing up / in with the invited email). */
export const inviteLink = (token: string) =>
  new URL(`${import.meta.env.BASE_URL}invite?token=${encodeURIComponent(token)}`, window.location.origin).toString()

export const teamService = {
  async overview(businessId: string): Promise<TeamOverview> {
    return unwrap(supabase.rpc('team_overview', { p_business: businessId }))
  },
  /** Returns the one-time invitation token (only its hash is stored). */
  async invite(businessId: string, email: string, roleCode: string, branchIds: string[] | null): Promise<string> {
    return unwrap(
      supabase.rpc('create_invitation', {
        p_business: businessId,
        p_email: email,
        p_role_code: roleCode,
        p_branch_ids: branchIds,
      }),
    )
  },
  async revoke(invitationId: string) {
    await unwrap(supabase.rpc('revoke_invitation', { p_invitation: invitationId }))
  },
  async setRole(memberId: string, roleCode: string) {
    await unwrap(supabase.rpc('set_member_role', { p_member: memberId, p_role_code: roleCode }))
  },
  async setStatus(memberId: string, status: 'active' | 'suspended') {
    await unwrap(supabase.rpc('set_member_status', { p_member: memberId, p_status: status }))
  },
  async setBranches(memberId: string, branchIds: string[] | null) {
    await unwrap(supabase.rpc('set_member_branches', { p_member: memberId, p_branch_ids: branchIds }))
  },
}
