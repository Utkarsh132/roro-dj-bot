import 'server-only'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma'
import { getEnv } from './env'

/**
 * Prisma client singleton.
 *
 * Prisma 7 requires an explicit driver adapter, so the pg pool is constructed
 * here from validated env. The instance is cached on `globalThis` because Next's
 * dev server re-evaluates modules on every hot reload and would otherwise open a
 * new connection pool each time until Postgres refuses new clients.
 */

function createClient(): PrismaClient {
  const env = getEnv()
  const adapter = new PrismaPg({ connectionString: env.databaseUrl, ...env.databasePool })

  return new PrismaClient({
    adapter,
    log: env.isDevelopment ? ['warn', 'error'] : ['error'],
  })
}

const globalForPrisma = globalThis as unknown as { __roroPrisma?: PrismaClient }

export const db: PrismaClient = globalForPrisma.__roroPrisma ?? createClient()

if (!getEnv().isProduction) {
  globalForPrisma.__roroPrisma = db
}

/**
 * The type of the client handed to a callback inside `db.$transaction`.
 * Service functions accept this so they compose inside a caller's transaction.
 */
export type Tx = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'
>

/** Either the root client or an open transaction — for service signatures. */
export type DbClient = PrismaClient | Tx

export { Prisma } from '@/generated/prisma'
