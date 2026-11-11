'use client'
import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

export const categories = [
  { value: 'BUG', label: 'Something is broken' }, { value: 'IDEA', label: 'A feature idea' },
  { value: 'NEW_PAGE', label: 'A new page suggestion' }, { value: 'USABILITY', label: 'Make something easier to use' },
  { value: 'OTHER', label: 'Other feedback' },
]
function csrfHeader(): Record<string, string> {
  const match = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]+)/)
  return match ? { 'x-roro-csrf': decodeURIComponent(match[1]) } : {}
}

export function FeedbackForm() {
  const [category, setCategory] = useState('BUG'); const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(''); const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false); const formRef = useRef<HTMLFormElement>(null)
  const submissionKey = useRef<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return
    const form = event.currentTarget; const fields = new FormData(form)
    submissionKey.current ??= crypto.randomUUID()
    const body = Object.fromEntries(['category','title','description','pagePath','steps','expected','device','website'].map(name => [name, fields.get(name) || '']))
    setBusy(true); setError(''); setNotice(''); setConflict(false)
    try {
      const response = await fetch('/api/feedback', { method: 'POST', credentials: 'same-origin',
        signal: AbortSignal.timeout(30_000),
        headers: { 'Content-Type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({ ...body, submissionKey: submissionKey.current }) })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) { setConflict(response.status === 409); throw Error(result.error?.message || 'Feedback could not be saved. Your text is retained; please retry.') }
      if (result.feedback?.accepted !== true || typeof result.feedback?.id !== 'string') throw Error('The receipt could not be confirmed. Your text is retained; please retry.')
      form.reset(); setCategory('BUG'); submissionKey.current = null
      setNotice('Thanks — your feedback was saved privately for RORO to review.')
    } catch (reason) { setError(reason instanceof DOMException && reason.name === 'TimeoutError'
      ? 'The receipt timed out. Your text is retained; retry to check the same submission.'
      : reason instanceof Error ? reason.message : 'Could not save feedback. Please retry.') }
    finally { setBusy(false) }
  }
  return <form ref={formRef} onSubmit={submit} className="mt-7 flex flex-col gap-5" aria-label="Send RORO feedback">
    <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>Your feedback includes the details you enter here. Copilot conversations, recordings and uploads are not attached automatically.</p>
    <Field label="What would you like to share?" required>{field => <Select {...field} name="category" value={category} onChange={event => setCategory(event.target.value)} options={categories} />}</Field>
    <Field label="A short title" required hint="For example: Audio stops when I switch tabs.">{field => <Input {...field} name="title" minLength={3} maxLength={120} autoComplete="off" />}</Field>
    <Field label={category === 'BUG' ? 'What happened?' : 'Tell us about your suggestion'} required hint="Be specific. Please leave out passwords, payment details and private conversations.">{field => <Textarea {...field} name="description" minLength={10} maxLength={4000} rows={5} />}</Field>
    <Field label="Which page?" optional hint="Use a path such as /lyrics or /beats. Leave out query strings and private links.">{field => <Input {...field} name="pagePath" maxLength={300} placeholder="/lyrics" autoComplete="off" />}</Field>
    <Field label={category === 'BUG' ? 'Steps to reproduce' : 'How would you use it?'} optional>{field => <Textarea {...field} name="steps" maxLength={1500} rows={3} />}</Field>
    <Field label={category === 'BUG' ? 'What did you expect instead?' : 'What would this improve?'} optional>{field => <Textarea {...field} name="expected" maxLength={1500} rows={3} />}</Field>
    <Field label="Device and browser" optional hint="For example: iPhone Air, Safari. Only include what is relevant.">{field => <Input {...field} name="device" maxLength={160} autoComplete="off" />}</Field>
    <div hidden aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
    {error && <p className="text-sm" role="alert" style={{ color: 'var(--color-danger-500)' }}>{error}</p>}
    {conflict && <div><Button type="button" variant="secondary" disabled={busy} onClick={()=>{ submissionKey.current=null; formRef.current?.requestSubmit() }}>Send edited text as new feedback</Button></div>}
    {notice && <p className="text-sm" role="status">{notice}</p>}
    <div><Button type="submit" disabled={busy}>{busy ? 'Saving feedback…' : 'Send feedback'}</Button></div>
  </form>
}
