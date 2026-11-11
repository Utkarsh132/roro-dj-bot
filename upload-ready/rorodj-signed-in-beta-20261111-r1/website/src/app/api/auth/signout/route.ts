import { mutation, noContent } from '@/lib/api'
import { signOut } from '@/server/services/auth-service'

export const POST = mutation(async () => {
  // Idempotent: signing out without a session is a no-op, not an error.
  await signOut()
  return noContent()
})
