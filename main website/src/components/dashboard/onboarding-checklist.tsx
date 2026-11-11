import Link from 'next/link'
import { Check } from 'lucide-react'
import type { OnboardingState } from '@/server/services/onboarding-service'

/**
 * Getting-started checklist.
 *
 * Rendered only while there is something left to do. A completed checklist that
 * stays on the dashboard forever is clutter, and worse, it teaches people to
 * ignore that part of the page.
 *
 * The next incomplete step is the only one with a button. Six equally weighted
 * calls to action is not a list of next steps, it is a menu — and the point of
 * onboarding is to answer "what now" with one thing rather than six.
 */
export function OnboardingChecklist({ state }: { state: OnboardingState }) {
  if (state.complete) return null

  const nextKey = state.steps.find((step) => !step.done)?.key

  return (
    <section
      className="rounded-[var(--radius-card)] border p-5"
      style={{
        borderColor: 'color-mix(in oklab, var(--accent) 32%, var(--border-subtle))',
        backgroundColor: 'color-mix(in oklab, var(--accent) 5%, var(--surface-raised))',
      }}
      aria-labelledby="onboarding-title"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id="onboarding-title"
          className="text-base font-semibold"
          style={{ color: 'var(--text-primary)' }}
        >
          Getting started
        </h2>
        <p className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
          {state.doneCount} of {state.total} done
        </p>
      </div>

      {/* Real progress, computed from the same counts as the steps — there is no
          stored percentage that could disagree with the list underneath it. */}
      <div
        className="mt-3 h-1.5 w-full overflow-hidden rounded-full"
        style={{ backgroundColor: 'var(--surface-inset)' }}
        role="progressbar"
        aria-valuenow={state.doneCount}
        aria-valuemin={0}
        aria-valuemax={state.total}
        aria-label="Getting started progress"
      >
        <div
          className="h-full rounded-full transition-[width] duration-500"
          style={{
            width: `${(state.doneCount / state.total) * 100}%`,
            background: 'linear-gradient(90deg, var(--accent), var(--secondary))',
          }}
        />
      </div>

      <ol className="mt-4 flex flex-col gap-2.5">
        {state.steps.map((step) => {
          const isNext = step.key === nextKey
          return (
            <li
              key={step.key}
              className="flex items-start gap-3 rounded-[var(--radius-control)] p-2.5"
              style={{
                backgroundColor: isNext ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <span
                aria-hidden
                className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border"
                style={{
                  borderColor: step.done ? 'transparent' : 'var(--border-strong)',
                  backgroundColor: step.done ? 'var(--secondary)' : 'transparent',
                }}
              >
                {step.done ? <Check className="size-3" style={{ color: '#fff' }} /> : null}
              </span>

              <span className="min-w-0 flex-1">
                <span
                  className="block text-sm font-medium"
                  style={{
                    color: step.done ? 'var(--text-muted)' : 'var(--text-primary)',
                    textDecoration: step.done ? 'line-through' : 'none',
                  }}
                >
                  {step.title}
                </span>
                {/* The reason is only shown for what to do next. On a done step
                    it is noise, and on a later step it is a wall of text
                    between the reader and the one thing that matters now. */}
                {isNext ? (
                  <span className="mt-1 block text-sm" style={{ color: 'var(--text-secondary)' }}>
                    {step.body}
                  </span>
                ) : null}
              </span>

              {isNext ? (
                <Link
                  href={step.href}
                  className="shrink-0 rounded-[var(--radius-control)] px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                >
                  {step.cta}
                </Link>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
