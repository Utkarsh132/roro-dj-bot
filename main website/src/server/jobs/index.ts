import 'server-only'
import { registerJobHandlers } from '@/lib/queue'
import { createBackgroundJobHandlers } from './handlers'

registerJobHandlers(createBackgroundJobHandlers())
