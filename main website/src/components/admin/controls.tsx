import type { ReactNode } from 'react'

/**
 * Form controls for staff mutations.
 *
 * Every staff form on RORO has the same shape — pick something, say why, submit
 * — and the "say why" half is not optional. `ReasonField` is therefore the only
 * reason input in the admin tooling: it is always required, always has a real
 * label, and always carries the sentence explaining where the text ends up. A
 * form that wanted to omit it would have to go out of its way.
 */

const CONTROL_STYLE = {
  borderColor: 'var(--border-subtle)',
  backgroundColor: 'var(--surface-base)',
  color: 'var(--text-primary)',
} as const

export function FieldRow({
  htmlFor,
  label,
  hint,
  children,
}: {
  htmlFor: string
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="grid gap-1">
      <label htmlFor={htmlFor} className="text-xs" style={{ color: 'var(--text-muted)' }}>
        {label}
      </label>
      {children}
      {hint ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}

export function AdminSelect({
  id,
  name,
  options,
  defaultValue,
  label,
  hint,
}: {
  id: string
  name: string
  options: Array<{ value: string; label: string }>
  defaultValue?: string
  label: string
  hint?: string
}) {
  return (
    <FieldRow htmlFor={id} label={label} hint={hint}>
      <select
        id={id}
        name={name}
        required
        defaultValue={defaultValue}
        className="h-10 rounded-[var(--radius-control)] border px-3 text-sm"
        style={CONTROL_STYLE}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldRow>
  )
}

export function AdminNumber({
  id,
  name,
  defaultValue,
  label,
  min,
  max,
  hint,
}: {
  id: string
  name: string
  defaultValue: number
  label: string
  min: number
  max: number
  hint?: string
}) {
  return (
    <FieldRow htmlFor={id} label={label} hint={hint}>
      <input
        id={id}
        name={name}
        type="number"
        inputMode="numeric"
        required
        min={min}
        max={max}
        step={1}
        defaultValue={defaultValue}
        className="h-10 w-24 rounded-[var(--radius-control)] border px-3 text-sm tabular-nums"
        style={CONTROL_STYLE}
      />
    </FieldRow>
  )
}

/**
 * The mandatory reason. Minimum length matches `requireReason` in the server
 * actions, so the browser and the server refuse the same empty input — but the
 * server check is the one that decides.
 */
export function ReasonField({
  id,
  name = 'reason',
  label = 'Reason (required)',
  rows = 3,
  placeholder,
  hint = 'Stored on the audit trail under your name. Write it for the colleague who reads this in six months.',
}: {
  id: string
  name?: string
  label?: string
  rows?: number
  placeholder?: string
  hint?: string
}) {
  return (
    <FieldRow htmlFor={id} label={label} hint={hint}>
      <textarea
        id={id}
        name={name}
        required
        minLength={3}
        rows={rows}
        placeholder={placeholder}
        className="rounded-[var(--radius-control)] border px-3 py-2 text-sm"
        style={CONTROL_STYLE}
      />
    </FieldRow>
  )
}

export function SubmitButton({
  children,
  tone = 'accent',
}: {
  children: ReactNode
  tone?: 'accent' | 'quiet' | 'danger'
}) {
  const style =
    tone === 'accent'
      ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)', borderColor: 'transparent' }
      : tone === 'danger'
        ? { backgroundColor: 'transparent', color: 'var(--color-danger-500)', borderColor: 'var(--color-danger-500)' }
        : { backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)', borderColor: 'var(--border-subtle)' }

  return (
    <button
      type="submit"
      className="inline-flex h-10 items-center justify-center rounded-[var(--radius-control)] border px-4 text-sm font-semibold"
      style={style}
    >
      {children}
    </button>
  )
}

export function CheckboxRow({
  id,
  name,
  label,
  defaultChecked,
  hint,
}: {
  id: string
  name: string
  label: string
  defaultChecked?: boolean
  hint?: string
}) {
  return (
    <div className="grid gap-1">
      <span className="flex items-center gap-2">
        <input
          id={id}
          name={name}
          type="checkbox"
          value="true"
          defaultChecked={defaultChecked}
          className="size-4"
          style={{ accentColor: 'var(--accent)' }}
        />
        <label htmlFor={id} className="text-sm" style={{ color: 'var(--text-primary)' }}>
          {label}
        </label>
      </span>
      {hint ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}
