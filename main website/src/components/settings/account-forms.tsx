'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button, Checkbox, Field, Input, Select, Textarea } from '@/components/ui'
import type { PreferenceInput } from '@/lib/account-settings'
import { AVAILABILITY_OPTIONS } from '@/lib/account-settings-options'

function csrf(): string {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

function useSave() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})
  const [notice, setNotice] = useState<string | null>(null)
  async function save(path: string, body: unknown, method = 'PATCH') {
    setBusy(true); setError(null); setFieldErrors({}); setNotice(null)
    try {
      const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'x-roro-csrf': csrf() }, body: JSON.stringify(body) })
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { error?: { message?: string; fieldErrors?: Record<string, string[]> } }
        setError(result.error?.message ?? 'Could not save your changes. Try again.')
        setFieldErrors(result.error?.fieldErrors ?? {})
        return false
      }
      return true
    } catch { setError('Could not reach the server. Your changes are still here.'); return false }
    finally { setBusy(false) }
  }
  return { busy, error, fieldErrors, notice, setNotice, save }
}

function SaveStatus({ error, notice }: { error: string | null; notice: string | null }) {
  return <>
    {error ? <p role="alert" className="text-sm" style={{ color: 'var(--color-danger-500)' }}>{error}</p> : null}
    {notice ? <p role="status" className="text-sm" style={{ color: 'var(--text-secondary)' }}>{notice}</p> : null}
  </>
}

export interface EditableProfile {
  displayName: string; handle: string; tagline: string | null; bio: string | null
  city: string | null; country: string | null; timezone: string | null
  genres: string[]; instruments: string[]; skills: string[]; languages: string[]
  responseTimeHours: number | null; availability: string; availabilityNote: string | null
}

export function ProfileForm({ initial }: { initial: EditableProfile }) {
  const state = useSave()
  const router = useRouter()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name) ?? '')
    const list = (name: string) => value(name).split(',').map((part) => part.trim()).filter(Boolean)
    const hours = value('responseTimeHours')
    if (await state.save('/api/account/profile', {
      displayName: value('displayName'), handle: value('handle'), tagline: value('tagline'), bio: value('bio'),
      city: value('city'), country: value('country'), timezone: value('timezone'),
      genres: list('genres'), instruments: list('instruments'), skills: list('skills'), languages: list('languages'),
      responseTimeHours: hours === '' ? null : Number(hours), availability: value('availability'), availabilityNote: value('availabilityNote'),
    })) { state.setNotice('Profile saved.'); router.refresh() }
  }
  const errors = (name: string) => state.fieldErrors[name]?.join(' ')
  return <form onSubmit={submit} className="space-y-4">
    <fieldset disabled={state.busy} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Display name" required error={errors('displayName')}>{(props) => <Input {...props} name="displayName" defaultValue={initial.displayName} minLength={2} maxLength={80} autoComplete="name" />}</Field>
        <Field label="Handle" required error={errors('handle')} hint="Up to three changes every 90 days.">{(props) => <Input {...props} name="handle" defaultValue={initial.handle} minLength={3} maxLength={30} autoComplete="username" />}</Field>
      </div>
      <Field label="Tagline" error={errors('tagline')}>{(props) => <Input {...props} name="tagline" defaultValue={initial.tagline ?? ''} maxLength={120} />}</Field>
      <Field label="Bio" error={errors('bio')}>{(props) => <Textarea {...props} name="bio" defaultValue={initial.bio ?? ''} maxLength={2000} />}</Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="City" error={errors('city')}>{(props) => <Input {...props} name="city" defaultValue={initial.city ?? ''} maxLength={80} autoComplete="address-level2" />}</Field>
        <Field label="Country code" error={errors('country')} hint="Two letters, such as DE or US.">{(props) => <Input {...props} name="country" defaultValue={initial.country ?? ''} maxLength={2} autoComplete="country" />}</Field>
      </div>
      <Field label="Time zone" error={errors('timezone')} hint="For example, Europe/Berlin.">{(props) => <Input {...props} name="timezone" defaultValue={initial.timezone ?? ''} maxLength={60} />}</Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {(['genres', 'instruments', 'skills', 'languages'] as const).map((name) => <Field key={name} label={name[0].toUpperCase() + name.slice(1)} error={errors(name)} hint="Separate entries with commas; up to 12.">{(props) => <Input {...props} name={name} defaultValue={initial[name].join(', ')} maxLength={500} />}</Field>)}
        <Field label="Availability" error={errors('availability')}>{(props) => <Select {...props} name="availability" defaultValue={initial.availability} options={AVAILABILITY_OPTIONS.map((value) => ({ value, label: value[0] + value.slice(1).toLowerCase() }))} />}</Field>
        <Field label="Typical response time (hours)" error={errors('responseTimeHours')}>{(props) => <Input {...props} type="number" name="responseTimeHours" defaultValue={initial.responseTimeHours ?? ''} min={1} max={720} step={1} />}</Field>
      </div>
      <Field label="Availability note" error={errors('availabilityNote')}>{(props) => <Input {...props} name="availabilityNote" defaultValue={initial.availabilityNote ?? ''} maxLength={200} />}</Field>
      <Button type="submit" isLoading={state.busy} loadingLabel="Saving profile">Save profile</Button>
    </fieldset>
    <SaveStatus error={state.error} notice={state.notice} />
  </form>
}

export function NotificationForm({ initial }: { initial: PreferenceInput[] }) {
  const [preferences, setPreferences] = useState(initial)
  const state = useSave()
  const router = useRouter()
  const change = (group: string, key: 'inApp' | 'email', checked: boolean) => setPreferences((rows) => rows.map((row) => row.group === group ? { ...row, [key]: checked } : row))
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (await state.save('/api/notifications/preferences', { preferences })) { state.setNotice('Notification preferences saved.'); router.refresh() }
  }
  return <form onSubmit={submit} className="space-y-4">
    <fieldset disabled={state.busy} className="space-y-3">
      {preferences.map((row) => <div key={row.group} className="flex flex-wrap items-center justify-between gap-3 border-t pt-3 first:border-t-0 first:pt-0" style={{ borderColor: 'var(--border-subtle)' }}>
        <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{row.group[0] + row.group.slice(1).toLowerCase()}</span>
        <div className="flex gap-4"><Checkbox aria-label={`${row.group.toLowerCase()} in-app notifications`} label="In app" checked={row.inApp} onChange={(event) => change(row.group, 'inApp', event.target.checked)} /><Checkbox aria-label={`${row.group.toLowerCase()} email notifications`} label="Email" checked={row.email} onChange={(event) => change(row.group, 'email', event.target.checked)} /></div>
      </div>)}
      <Button type="submit" isLoading={state.busy} loadingLabel="Saving preferences">Save notifications</Button>
    </fieldset>
    <SaveStatus error={state.error} notice={state.notice} />
  </form>
}

export function PasswordForm() {
  const state = useSave()
  const router = useRouter()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const target = event.currentTarget
    const form = new FormData(target)
    if (await state.save('/api/account/password', Object.fromEntries(form), 'POST')) {
      target.reset(); state.setNotice('Password changed. Your other sessions have been signed out.'); router.refresh()
    }
  }
  return <form onSubmit={submit} className="space-y-4">
    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>This session stays signed in. All other sessions, including Copilot sessions on other devices, end immediately.</p>
    <fieldset disabled={state.busy} className="space-y-4">
      {(['currentPassword', 'newPassword', 'confirmPassword'] as const).map((name) => <Field key={name} label={name === 'currentPassword' ? 'Current password' : name === 'newPassword' ? 'New password' : 'Confirm new password'} required error={state.fieldErrors[name]?.join(' ')}>{(props) => <Input {...props} type="password" name={name} minLength={name === 'currentPassword' ? 1 : 10} maxLength={200} autoComplete={name === 'currentPassword' ? 'current-password' : 'new-password'} />}</Field>)}
      <Button type="submit" isLoading={state.busy} loadingLabel="Changing password">Change password</Button>
    </fieldset>
    <SaveStatus error={state.error} notice={state.notice} />
  </form>
}

export function DeactivationForm() {
  const state = useSave()
  const router = useRouter()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    if (await state.save('/api/account/deactivate', { currentPassword: form.get('currentPassword'), reason: form.get('reason'), confirmed: form.get('confirmed') === 'on' }, 'POST')) {
      window.dispatchEvent(new Event('roro:authentication-changed'))
      if ('BroadcastChannel' in window) { const channel = new BroadcastChannel('roro-auth-state'); channel.postMessage({ type: 'signed-out' }); channel.close() }
      router.replace('/signin')
      router.refresh()
    }
  }
  return <form onSubmit={submit} className="space-y-4">
    <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Deactivation hides your profile and signs out every session. Your existing orders, licences, messages and uploaded files are retained.</p>
    <fieldset disabled={state.busy} className="space-y-4">
      <Field label="Current password" required error={state.fieldErrors.currentPassword?.join(' ')}>{(props) => <Input {...props} type="password" name="currentPassword" maxLength={200} autoComplete="current-password" />}</Field>
      <Field label="Reason" optional error={state.fieldErrors.reason?.join(' ')}>{(props) => <Textarea {...props} name="reason" maxLength={500} rows={2} />}</Field>
      <Checkbox name="confirmed" required label="I understand that deactivation ends access to my account and Copilot." />
      <Button type="submit" variant="danger" isLoading={state.busy} loadingLabel="Deactivating account">Deactivate account</Button>
    </fieldset>
    <SaveStatus error={state.error} notice={state.notice} />
  </form>
}
