import { json, readQuery, route, withRateLimit } from '@/lib/api'
import { rateLimitVisitorKey } from '@/lib/rate-limit-identity'
import { strictObject, z } from '@/lib/validation'
import { autocomplete } from '@/server/services/search-service'

const querySchema = strictObject({
  q: z.string().trim().max(60),
})

export const GET = route(async (request) => {
  // Typeahead fires per keystroke, so the bucket matters more here than on the
  // full search endpoint.
  await withRateLimit('search:query', await rateLimitVisitorKey())

  const { q } = readQuery(request, querySchema)
  // A prefix that is too short returns empty results rather than an error.
  const suggestions = await autocomplete(q)

  const response = json(suggestions)
  response.headers.set('Cache-Control', 'private, max-age=15')
  return response
})
