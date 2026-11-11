import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // The repo sits inside a home directory that contains its own package-lock,
  // so the workspace root has to be pinned or Turbopack walks up and picks the
  // wrong one.
  turbopack: {
    root: __dirname,
  },
  serverExternalPackages: ['@prisma/adapter-pg', 'pg', 'sharp', 'ioredis', 'bullmq', 'nodemailer'],
  images: {
    // All imagery is served through our own asset routes, never hotlinked.
    remotePatterns: [],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      {
        source: '/lyric-dj/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
        ],
      },
      {
        source: '/lyrics',
        headers: [
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
        ],
      },
    ]
  },
}

export default nextConfig
