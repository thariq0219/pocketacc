export type Tone = 'slate' | 'green' | 'amber' | 'red' | 'sky'

export function statusTone(status: string): Tone {
  switch (status) {
    case 'active':
      return 'green'
    case 'trial':
      return 'sky'
    case 'pending_approval':
      return 'amber'
    default:
      return 'red'
  }
}
