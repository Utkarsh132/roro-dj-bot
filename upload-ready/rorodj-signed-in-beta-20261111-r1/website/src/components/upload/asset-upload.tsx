'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui'
import {
  errorMessage,
  formatBytes,
  uploadAsset,
  type UploadPurpose,
  type UploadVisibility,
  type UploadedAssetSummary,
} from './upload-client'

/**
 * One file, one asset row.
 *
 * The API validates uploads by probing the bytes rather than trusting the
 * filename or the browser's MIME guess, so a `.txt` renamed to `.wav` is
 * rejected server-side. This component therefore keeps its own `accept` hint
 * advisory and shows the server's refusal verbatim — the server is the one that
 * actually looked at the file.
 */

export interface AssetUploadProps {
  label: string
  hint?: string
  purpose: UploadPurpose
  visibility: UploadVisibility
  /** Advisory filter for the file picker only; never a validation. */
  accept?: string
  asset: UploadedAssetSummary | null
  onUploaded: (asset: UploadedAssetSummary | null) => void
  disabled?: boolean
}

export function AssetUpload({
  label,
  hint,
  purpose,
  visibility,
  accept,
  asset,
  onUploaded,
  disabled = false,
}: AssetUploadProps) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const uploadAbort = useRef<AbortController | null>(null)
  useEffect(() => () => uploadAbort.current?.abort(), [])
  const [progress, setProgress] = useState<number | null>(null)
  const [stage, setStage] = useState<'preparing' | 'uploading' | 'checking'>('uploading')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [filename, setFilename] = useState<string | null>(null)

  const send = useCallback(
    async (file: File) => {
      setError(null)
      setBusy(true)
      setProgress(0)
      setFilename(file.name)
      const controller = new AbortController()
      uploadAbort.current = controller
      try {
        const uploaded = await uploadAsset(file, {
          purpose,
          visibility,
          onProgress: setProgress,
          signal: controller.signal,
          onStage: (next) => { setStage(next); setProgress(next === 'checking' ? 100 : 0) },
        })
        onUploaded(uploaded)
      } catch (caught) {
        setError(errorMessage(caught))
      } finally {
        if (uploadAbort.current === controller) uploadAbort.current = null
        setBusy(false)
        setProgress(null)
      }
    },
    [onUploaded, purpose, visibility],
  )

  const errorId = `${inputId}-error`
  const hintId = `${inputId}-hint`

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={inputId} className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </p>
      ) : null}

      <div
        onDragOver={(event) => {
          if (disabled || busy) return
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          if (disabled || busy) return
          event.preventDefault()
          setDragging(false)
          const file = event.dataTransfer.files.item(0)
          if (file) void send(file)
        }}
        className="flex flex-col items-center gap-3 rounded-[var(--radius-card)] border border-dashed px-4 py-8 text-center transition-colors"
        style={{
          borderColor: dragging ? 'var(--accent)' : 'var(--border-subtle)',
          backgroundColor: dragging ? 'var(--accent-soft)' : 'var(--surface-inset)',
        }}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          className="sr-only"
          accept={accept}
          disabled={disabled || busy}
          aria-describedby={[hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined}
          aria-invalid={error ? true : undefined}
          onChange={(event) => {
            const file = event.target.files?.item(0)
            if (file) void send(file)
            // Reset so re-picking the same file after a rejection still fires.
            event.target.value = ''
          }}
        />

        {asset ? (
          <div className="flex flex-col items-center gap-1">
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {asset.originalName ?? filename ?? 'Uploaded file'}
            </p>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {[asset.mimeType, formatBytes(asset.byteSize), asset.durationSeconds ? `${Math.round(asset.durationSeconds)}s` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        ) : (
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Drag a file here, or choose one below.
          </p>
        )}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled || busy}
            isLoading={busy}
            loadingLabel={stage === 'preparing' ? 'Preparing file' : stage === 'checking' ? 'Checking file' : 'Uploading'}
            onClick={() => inputRef.current?.click()}
          >
            {asset ? 'Replace file' : 'Choose file'}
          </Button>
          {busy ? <Button type="button" variant="ghost" size="sm" onClick={() => uploadAbort.current?.abort('discard-upload')}>Cancel upload</Button> : null}
          {asset && !busy ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => {
                onUploaded(null)
                setFilename(null)
                setError(null)
              }}
            >
              Remove
            </Button>
          ) : null}
        </div>

        {busy ? (
          <div className="w-full max-w-sm">
            <div
              className="h-2 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--surface-raised)' }}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress === null ? undefined : Math.round(progress)}
              aria-label={`${stage === 'preparing' ? 'Preparing' : stage === 'checking' ? 'Checking' : 'Uploading'} ${filename ?? 'file'}`}
            >
              <div
                className="h-full transition-[width] duration-150"
                style={{
                  width: progress === null ? '100%' : `${Math.round(progress)}%`,
                  backgroundColor: 'var(--accent)',
                }}
              />
            </div>
            <p className="mt-1 text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {stage === 'preparing' ? 'Preparing file — ' : stage === 'checking' ? 'The server is checking the file. ' : ''}
              {stage === 'checking' ? '' : progress === null ? 'Uploading…' : `${Math.round(progress)}%`}
            </p>
          </div>
        ) : null}
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium" style={{ color: 'var(--color-danger-500)' }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
