'use client'
import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { categories } from './feedback-form'

type Item = { id: string; category: string; status: string; title: string; description: string; pagePath: string | null; steps: string | null; expected: string | null; device: string | null; createdAt: string }
type Page = { feedback: Item[]; nextCursor: string | null }
const statuses = ['OPEN','IN_REVIEW','PLANNED','DONE','DECLINED'].map(value => ({ value, label: value.replaceAll('_',' ').toLowerCase() }))
export function FeedbackInbox({ initial }: { initial: Page }) {
  const [page, setPage] = useState(initial); const [category, setCategory] = useState(''); const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false); const [error, setError] = useState('')
  async function load(cursor?: string | null) {
    setBusy(true); setError('')
    try {
      const query = new URLSearchParams(); if (category) query.set('category',category); if (status) query.set('status',status); if (cursor) query.set('cursor',cursor)
      const response = await fetch('/api/feedback?'+query, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30_000) })
      const body = await response.json(); if (!response.ok) throw Error(body.error?.message || 'Could not load feedback.')
      setPage(body)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load feedback.') } finally { setBusy(false) }
  }
  async function update(id: string, value: string) {
    setBusy(true); setError('')
    try {
      const cookie = document.cookie.match(/(?:^|;\s*)roro_csrf=([^;]+)/)?.[1]
      const response = await fetch('/api/feedback/'+encodeURIComponent(id), { method: 'PATCH', credentials: 'same-origin',
        signal: AbortSignal.timeout(30_000),
        headers: { 'Content-Type':'application/json', 'x-roro-csrf':cookie ? decodeURIComponent(cookie) : '' }, body: JSON.stringify({ status: value }) })
      const body = await response.json(); if (!response.ok) throw Error(body.error?.message || 'Could not update feedback.')
      setPage(previous => ({ ...previous, feedback: previous.feedback.map(item => item.id===id ? { ...item, status:value } : item) }))
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update feedback.') } finally { setBusy(false) }
  }
  return <section aria-label="Private feedback inbox" className="mt-6 flex flex-col gap-5">
    <div className="flex flex-col gap-3 sm:flex-row"><Select aria-label="Feedback category filter" value={category} onChange={e=>setCategory(e.target.value)} options={[{ value:'',label:'All categories' },...categories]} /><Select aria-label="Feedback status filter" value={status} onChange={e=>setStatus(e.target.value)} options={[{ value:'',label:'All statuses' },...statuses]} /><Button disabled={busy} onClick={()=>void load()}>Apply filters</Button></div>
    {error && <p role="alert">{error}</p>}
    {!page.feedback.length && <p>No feedback matches these filters.</p>}
    {page.feedback.map(item=><article key={item.id} className="rounded-lg border p-4" style={{ borderColor:'var(--border-subtle)' }}>
      <p className="text-xs" style={{ color:'var(--text-muted)' }}>{categories.find(c=>c.value===item.category)?.label} · {new Date(item.createdAt).toLocaleDateString()}</p>
      <h2 className="mt-2 text-lg font-semibold break-words">{item.title}</h2><p className="mt-2 whitespace-pre-wrap break-words text-sm">{item.description}</p>
      {item.pagePath && <p className="mt-3 text-sm">Page: <Link className="underline" href={item.pagePath}>{item.pagePath}</Link></p>}
      {item.steps && <div className="mt-3 text-sm"><b>Steps / use case</b><p className="whitespace-pre-wrap break-words">{item.steps}</p></div>}
      {item.expected && <div className="mt-3 text-sm"><b>Expected / benefit</b><p className="whitespace-pre-wrap break-words">{item.expected}</p></div>}
      {item.device && <p className="mt-3 text-sm">Device: {item.device}</p>}
      <div className="mt-4 max-w-xs"><Select aria-label={`Status for ${item.title}`} value={item.status} disabled={busy} options={statuses} onChange={e=>void update(item.id,e.target.value)} /></div>
    </article>)}
    <div className="flex gap-3"><Button disabled={busy} onClick={()=>void load()}>First page</Button>{page.nextCursor && <Button disabled={busy} onClick={()=>void load(page.nextCursor)}>Next page</Button>}</div>
  </section>
}
