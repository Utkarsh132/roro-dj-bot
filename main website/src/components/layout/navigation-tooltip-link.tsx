'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import { Tooltip } from '@/components/ui/tooltip'

interface NavigationLinkProps {
  href: string
  label: string
  children: ReactNode
}

// Tooltip clones its trigger to attach aria-describedby. Construct that trigger
// within this client boundary: server-rendered children can be deferred RSC
// nodes rather than the direct ReactElement cloneElement requires.
export function NavigationTooltipLink({ href, label, children }: NavigationLinkProps) {
  return (
    <Tooltip content={label} side="bottom" delay={150}>
      <Link
        href={href}
        aria-label={label}
        className="nav-link relative flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-control)]"
        style={{ color: 'var(--text-secondary)' }}
      >
        {children}
      </Link>
    </Tooltip>
  )
}

export function NavigationTooltipIconLink({
  href,
  label,
  count = 0,
  children,
}: NavigationLinkProps & { count?: number }) {
  return (
    <Tooltip content={label} side="bottom" delay={150}>
      <Link
        href={href}
        className="nav-icon relative shrink-0 rounded-full p-2"
        aria-label={count > 0 ? `${label}, ${count} unread` : label}
      >
        {children}
        {count > 0 ? (
          <span
            className="absolute top-0.5 right-0.5 flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {count > 99 ? '99+' : count}
          </span>
        ) : null}
      </Link>
    </Tooltip>
  )
}
