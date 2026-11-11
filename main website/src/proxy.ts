import { NextResponse, type NextRequest } from 'next/server'

/**
 * Makes the request path visible to server components.
 *
 * Next does not expose the pathname to a layout, and the layout is the only
 * place that renders for every route — so traffic measurement needs the path
 * put somewhere it can read. A request header set here is that channel.
 *
 * Named `proxy`, not `middleware`: Next 16 deprecated the middleware file
 * convention, and shipping against a deprecated name means a warning on every
 * build and a rename forced by a future upgrade instead of chosen now.
 *
 * Nothing else happens here. It runs on every request including
 * static assets, so anything expensive here is paid on every byte the site
 * serves; the matcher below keeps it off those paths entirely.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers)
  headers.set('x-pathname', request.nextUrl.pathname)
  return NextResponse.next({ request: { headers } })
}

export const config = {
  matcher: [
    // Everything except Next's own assets, the API, and files with an
    // extension — none of which is a page view.
    '/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)',
  ],
}
