/**
 * Rotate the seeded passwords before the site is exposed publicly.
 *
 * The seed gives every demo account one shared, documented password. That is
 * fine on a machine only you can reach and wrong the moment the site has a
 * public URL: the staff accounts include a full ADMIN, and anyone who has seen
 * the repository could sign in as them.
 *
 * Staff get one strong password, printed once here. The ordinary demo accounts
 * get a separate shared password that is safe to hand to testers, because those
 * accounts exist to be signed into.
 *
 * The scrypt parameters are duplicated from lib/crypto rather than imported:
 * that module is marked `server-only`, which throws outside a Next.js server
 * context. They must stay in step — if lib/crypto's constants change, change
 * them here too or every rotated password stops verifying.
 *
 * Run: npx tsx scripts/ops/rotate-demo-passwords.ts
 */
import { randomBytes, scrypt as scryptCb } from 'node:crypto'
import { promisify } from 'node:util'
import { PrismaClient } from '../../src/generated/prisma'
import { PrismaPg } from '@prisma/adapter-pg'

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>

const N = 2 ** 15
const R = 8
const P = 1
const KEYLEN = 64
const MAXMEM = 96 * 1024 * 1024

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const derived = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM })
  return ['scrypt', N, R, P, salt.toString('base64'), derived.toString('base64')].join('$')
}

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })

async function main(): Promise<void> {
  const staffPassword = `Roro-${randomBytes(15).toString('base64url')}`
  const testerPassword = `RoroTest-${randomBytes(6).toString('base64url')}`

  const [staffHash, testerHash] = await Promise.all([
    hashPassword(staffPassword),
    hashPassword(testerPassword),
  ])

  const staff = await db.user.updateMany({
    where: { staffRole: { not: null } },
    data: { passwordHash: staffHash },
  })
  const testers = await db.user.updateMany({
    where: { staffRole: null, deletedAt: null },
    data: { passwordHash: testerHash },
  })

  console.log(`STAFF_PASSWORD  ${staffPassword}   (${staff.count} accounts)`)
  console.log(`TESTER_PASSWORD ${testerPassword}   (${testers.count} accounts)`)
  await db.$disconnect()
}

main().catch((error: unknown) => {
  console.error('Failed:', error)
  process.exitCode = 1
})
