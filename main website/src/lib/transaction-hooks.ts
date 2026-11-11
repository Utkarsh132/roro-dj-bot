import 'server-only'
import type { DbClient } from './db'

const commits = new WeakMap<object, Array<() => void>>()

/** Hooks belong to the outer service transaction, never to a nested helper. */
export function beginCommitHooks(client: DbClient): void { commits.set(client, []) }
export function discardCommitHooks(client: DbClient): void { commits.delete(client) }
export function takeCommitHooks(client: DbClient): Array<() => void> {
  const hooks = commits.get(client) ?? []
  commits.delete(client)
  return hooks
}
export function afterCommit(client: DbClient, action: () => void): void {
  const hooks = commits.get(client)
  if (hooks) hooks.push(action)
  else if ('$transaction' in client) action()
  // An externally managed transaction has no observable commit boundary. Do
  // not announce speculative revocation; event-time DB authorization and the
  // bounded lifetime still protect streams if that caller omits the hint.
}
