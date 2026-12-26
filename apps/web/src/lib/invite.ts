/**
 * The invitation a new staff member opened. Kept on the device (not just this tab), so it
 * survives creating an account and confirming the email in another tab.
 */
const KEY = 'pocketacc.inviteToken'

export const pendingInvite = (): string | null => {
  try {
    return localStorage.getItem(KEY) || sessionStorage.getItem(KEY)
  } catch {
    return null
  }
}
export const rememberInvite = (token: string) => localStorage.setItem(KEY, token)
export const forgetInvite = () => {
  localStorage.removeItem(KEY)
  sessionStorage.removeItem(KEY)
}
