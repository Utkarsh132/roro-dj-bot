import 'dotenv/config'
import { db } from '../src/lib/db'
import { changeCopilotPolicy, type CopilotPolicyAction } from '../src/server/services/dj-copilot-policy-admin'

async function main() {
  const args = process.argv.slice(2)
  const [action] = args
  if (!['grant', 'withdraw', 'enable', 'disable'].includes(action)) throw new Error('Choose grant, withdraw, enable or disable')
  let userId: string | undefined; let execute = false; let acknowledged = false
  for (let index = 1; index < args.length; index++) {
    if (args[index] === '--user-id' && args[index + 1]) userId = args[++index]
    else if (args[index] === '--execute') execute = true
    else if (args[index] === '--ack-local') acknowledged = true
    else throw new Error('Unknown or incomplete argument')
  }
  const url = new URL(process.env.DATABASE_URL ?? '')
  if (url.hostname !== '127.0.0.1' || url.port !== '55434' || url.pathname !== '/roro'
    || (url.searchParams.get('schema') ?? 'public') !== 'public') throw new Error('This operator tool only permits the verified local database')
  if (execute && !acknowledged) throw new Error('Execution requires --ack-local; review is the default')
  const result = await changeCopilotPolicy({ action: action as CopilotPolicyAction, userId, execute })
  // Neither IDs, account credentials nor membership inventories are printed.
  console.log(JSON.stringify(result))
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Policy review failed'); process.exitCode = 1 })
  .finally(() => db.$disconnect())
