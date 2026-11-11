import 'dotenv/config'
import { db } from '@/lib/db'
import { hashPassword } from '@/lib/crypto'
async function main() {
  console.log('users', await db.user.count())
  console.log('hash', (await hashPassword('x')).slice(0, 20))
}
main().then(() => db.$disconnect())
