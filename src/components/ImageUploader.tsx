'use client'

import { useState, useRef, useMemo, useEffect } from 'react'
import { Upload, Image as ImageIcon, Loader2, Sparkles, RotateCcw, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import * as Sentry from '@sentry/nextjs'
import { VARIANT_THEMES } from '@/lib/variants'
import { logger } from '@/lib/logger'
import {
  canCancelItem,
  canRemoveItem,
  canRetryItem,
  describeFailures,
  describeSummary,
  isFailedStatus,
  selectItemsToStart,
  summarizeQueue,
  type QueueItemStatus,
  type UploadQueueItem,
} from '@/lib/uploadQueue'

interface ImageUploaderProps {
  onUploadComplete?: () => void
}

// Leaves the success message visible briefly before the parent reacts (e.g. closes the modal).
const COMPLETION_CALLBACK_DELAY_MS = 2000

const ITEM_STATUS_LABELS: Record<QueueItemStatus, string> = {
  queued: 'Queued',
  uploading: 'Uploading…',
  generating: 'Creating coloring page…',
  completed: 'Ready',
  upload_error: 'Upload failed',
  generation_error: 'Generation failed',
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message
  }
  return fallback
}
const MIN_AGE = 2
const MAX_AGE = 10

function describeAgeStyle(age: number): string {
  if (age <= 3) {
    return 'Designed with huge shapes and extra-bold lines so toddlers can scribble freely.'
  }

  if (age <= 5) {
    return 'Clear outlines and roomy spaces—perfect for preschool artists finding their grip.'
  }

  if (age <= 8) {
    return 'Balanced detail and variety to keep early elementary kids engaged without overwhelming them.'
  }

  return 'Fine lines and intricate patterns tailored to big kids who crave more challenge.'
}

export default function ImageUploader({ onUploadComplete }: ImageUploaderProps) {
  const [items, setItems] = useState<UploadQueueItem[]>([])
  const itemsRef = useRef<UploadQueueItem[]>([])
  const cancelledIdsRef = useRef(new Set<string>())
  const itemCounterRef = useRef(0)
  const batchAgeRef = useRef(4)
  const [error, setError] = useState<string>('')
  const [targetAge, setTargetAge] = useState<number>(4)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const onUploadCompleteRef = useRef(onUploadComplete)
  const { user } = useAuth()
  const promptIdeas = useMemo(
    () => VARIANT_THEMES.filter(theme => theme.packType !== 'community').slice(0, 4),
    []
  )

  const summary = useMemo(() => summarizeQueue(items), [items])
  const status = summary.status
  const failureMessage = useMemo(() => describeFailures(items), [items])

  useEffect(() => {
    onUploadCompleteRef.current = onUploadComplete
  }, [onUploadComplete])

  // Only notify the parent once every file has a finished coloring page; with failures the
  // user stays on the queue to retry, and can finish manually.
  useEffect(() => {
    if (status !== 'completed') return
    const timer = setTimeout(() => {
      onUploadCompleteRef.current?.()
    }, COMPLETION_CALLBACK_DELAY_MS)
    return () => clearTimeout(timer)
  }, [status])

  const commitItems = (next: UploadQueueItem[]) => {
    itemsRef.current = next
    setItems(next)
  }

  const getItem = (id: string) => itemsRef.current.find(item => item.id === id)

  const updateItem = (id: string, patch: Partial<UploadQueueItem>) => {
    if (!getItem(id)) return
    commitItems(itemsRef.current.map(item => (item.id === id ? { ...item, ...patch } : item)))
  }

  const isCancelled = (id: string) => cancelledIdsRef.current.has(id)

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    return Sentry.startSpan(
      {
        op: 'ui.upload',
        name: 'Image Upload Process',
      },
      async (span) => {
        const files = event.target.files

        if (!files || files.length === 0) {
          return
        }

        span.setAttribute('fileCount', files.length)
        span.setAttribute('targetAge', targetAge)

        if (!user) {
          setError('Please sign in to upload images')
          return
        }

        const validFiles: File[] = []

        for (const file of Array.from(files)) {
          if (!file.type.startsWith('image/')) {
            setError(`${file.name} is not an image file`)
            return
          }

          if (file.size > 10 * 1024 * 1024) {
            setError(`${file.name} is too large (max 10MB)`)
            return
          }

          validFiles.push(file)
        }

        logger.info(`Uploading ${validFiles.length} images...`)
        setError('')
        startBatch(validFiles, targetAge)
      }
    )
  }

  const startBatch = (files: File[], age: number) => {
    batchAgeRef.current = age
    cancelledIdsRef.current.clear()
    commitItems(
      files.map(file => ({
        id: `upload-${++itemCounterRef.current}`,
        file,
        name: file.name,
        status: 'queued' as const,
      }))
    )
    pumpQueue()
  }

  const pumpQueue = () => {
    for (const item of selectItemsToStart(itemsRef.current)) {
      updateItem(item.id, { status: 'uploading', error: undefined })
      void processItem(item.id)
    }
  }

  const processItem = async (id: string) => {
    const item = getItem(id)
    if (!item) return

    let uploaded: { imageId: string; publicUrl: string } | null
    try {
      uploaded = await uploadFile(id, item.file)
    } catch (err) {
      logger.error(`Upload error for ${item.name}`, err)
      if (!isCancelled(id)) {
        Sentry.captureException(err)
        updateItem(id, { status: 'upload_error', error: errorMessage(err, 'Upload failed') })
      }
      pumpQueue()
      return
    }

    if (!uploaded) {
      pumpQueue()
      return
    }

    updateItem(id, {
      status: 'generating',
      imageId: uploaded.imageId,
      originalUrl: uploaded.publicUrl,
    })
    pumpQueue()
    await runGeneration(id)
  }

  /** Uploads to storage and creates the image record. Returns null if cancelled mid-flight. */
  const uploadFile = async (id: string, file: File) => {
    logger.info(`Uploading ${file.name}...`)

    const fileExt = file.name.split('.').pop()
    const fileName = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}.${fileExt}`
    const filePath = `uploads/${fileName}`

    const { error: uploadError } = await supabase.storage
      .from('images')
      .upload(filePath, file)

    if (uploadError) throw uploadError

    if (isCancelled(id)) {
      await supabase.storage.from('images').remove([filePath])
      logger.info(`Cancelled upload of ${file.name}`)
      return null
    }

    const { data: { publicUrl } } = supabase.storage
      .from('images')
      .getPublicUrl(filePath)

    const { data: dbData, error: dbError } = await supabase
      .from('images')
      .insert({
        name: file.name,
        original_url: publicUrl,
        user_id: user?.id || 'anonymous',
        status: 'processing' as const,
      })
      .select()
      .single()

    if (dbError) throw dbError

    if (isCancelled(id)) {
      await supabase.from('images').delete().eq('id', dbData.id)
      await supabase.storage.from('images').remove([filePath])
      logger.info(`Cancelled upload of ${file.name}`)
      return null
    }

    return { imageId: dbData.id as string, publicUrl }
  }

  const runGeneration = async (id: string) => {
    const item = getItem(id)
    if (!item?.imageId) return

    try {
      const coloringPageUrl = await requestColoringPageGeneration(
        item.imageId,
        item.originalUrl ?? '',
        batchAgeRef.current
      )
      updateItem(id, { status: 'completed', coloringPageUrl, error: undefined })
      logger.info(`Completed processing ${item.name}`)
    } catch (err) {
      logger.error(`Failed to process ${item.name}`, err)
      Sentry.captureException(err)
      updateItem(id, {
        status: 'generation_error',
        error: errorMessage(err, 'Failed to generate coloring page'),
      })
      await setImageRecordStatus(item.imageId, 'error')
    }
  }

  const setImageRecordStatus = async (imageId: string, nextStatus: 'processing' | 'error') => {
    try {
      const { error: updateError } = await supabase
        .from('images')
        .update({ status: nextStatus, updated_at: new Date().toISOString() })
        .eq('id', imageId)
      if (updateError) throw updateError
    } catch (err) {
      logger.error(`Failed to mark image ${imageId} as ${nextStatus}`, err)
    }
  }

  const requestColoringPageGeneration = async (
    imageId: string,
    imageUrl: string,
    age: number
  ): Promise<string> => {
    const {
      data: { session },
    } = await supabase.auth.getSession()

    const accessToken = session?.access_token

    if (!accessToken) {
      throw new Error('Missing authenticated session')
    }

    const response = await fetch('/api/generate-coloring-page', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ imageId, imageUrl, age }),
    })

    const result = await response.json().catch(() => null)

    if (!response.ok || !result?.coloringPageUrl) {
      throw new Error(result?.error || 'Failed to generate coloring page')
    }

    return result.coloringPageUrl as string
  }

  const retryItem = async (id: string) => {
    const item = getItem(id)
    if (!item || !canRetryItem(item)) return

    if (item.status === 'upload_error') {
      updateItem(id, { status: 'queued', error: undefined })
      pumpQueue()
      return
    }

    if (!item.imageId) return
    updateItem(id, { status: 'generating', error: undefined })
    await setImageRecordStatus(item.imageId, 'processing')
    await runGeneration(id)
  }

  const retryAllFailed = () => {
    itemsRef.current
      .filter(item => isFailedStatus(item.status))
      .forEach(item => void retryItem(item.id))
  }

  const removeItem = (id: string) => {
    const item = getItem(id)
    if (!item) return
    if (canCancelItem(item)) {
      cancelledIdsRef.current.add(id)
    } else if (!canRemoveItem(item)) {
      return
    }
    commitItems(itemsRef.current.filter(entry => entry.id !== id))
    pumpQueue()
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (status !== 'idle') return
    const files = event.dataTransfer.files
    if (files && files.length > 0) {
      const mockEvent = { target: { files } } as React.ChangeEvent<HTMLInputElement>
      handleFileSelect(mockEvent)
    }
  }

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
  }

  const resetUploader = () => {
    cancelledIdsRef.current.clear()
    commitItems([])
    setError('')
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const finishWithFailures = () => {
    onUploadCompleteRef.current?.()
  }
  return (
    <div className="w-full" data-testid="image-uploader">
      {(error || failureMessage) && (
        <div role="alert" className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
          <p className="text-red-600 text-sm">{error || failureMessage}</p>
        </div>
      )}

      <div
        className={`
          relative cursor-pointer rounded-[2.5rem] border-4 border-dashed p-12 text-center transition-all duration-300
          ${status === 'idle' ? 'border-[#FFB3BA] bg-white/90 hover:border-[#FF6F91] hover:bg-[#FFE6EB] hover:shadow-[12px_12px_0_0_#FFB3BA]' : ''}
          ${status === 'uploading' || status === 'processing' ? 'border-[#FFD166] bg-[#FFF3BF] shadow-[10px_10px_0_0_#FFB84C]' : ''}
          ${status === 'completed' ? 'border-[#A0E7E5] bg-[#E0F7FA] shadow-[10px_10px_0_0_#55C6C0]' : ''}
          ${status === 'partial' ? 'border-[#FFB3BA] bg-[#FFF5F7] shadow-[10px_10px_0_0_#FFB3BA]' : ''}
          ${status === 'error' ? 'border-red-300 bg-red-50 shadow-[10px_10px_0_0_rgba(239,68,68,0.35)]' : ''}
        `}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onClick={() => status === 'idle' && user && fileInputRef.current?.click()}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleFileSelect}
          className="hidden"
          disabled={status !== 'idle'}
        />

        {status === 'idle' && (
          <>
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-[#FF6F91] text-white shadow-inner">
              <Upload className="h-10 w-10" />
            </div>
            <h3 className="mb-3 text-2xl font-extrabold text-[#3A2E39]">
              {user ? 'Drop your images here or click to browse' : 'Sign in to upload images'}
            </h3>
            <p className="text-base font-semibold text-[#594144]">
              {user ? 'Supports JPEG, PNG, WebP • Max 10MB each • Select multiple files' : 'Create an account to transform your photos into coloring pages'}
            </p>
            <div
              className="mx-auto mt-8 w-full max-w-md text-left"
              onClick={(event) => event.stopPropagation()}
            >
              <label
                htmlFor="age-slider"
                className="mb-2 block text-xs font-bold uppercase tracking-wide text-[#594144]"
              >
                Age focus
              </label>
              <div className="mb-3 flex justify-between text-[11px] font-semibold text-[#9B6A6C]">
                <span>Toddlers ({MIN_AGE})</span>
                <span>Big kids ({MAX_AGE})</span>
              </div>
              <input
                id="age-slider"
                type="range"
                min={MIN_AGE}
                max={MAX_AGE}
                step={1}
                value={targetAge}
                onChange={(event) => setTargetAge(Number(event.target.value))}
                onPointerDown={(event) => event.stopPropagation()}
                onPointerUp={(event) => event.stopPropagation()}
                disabled={!user}
                aria-valuetext={`Tailored for ages ${targetAge}`}
                className="h-2 w-full cursor-pointer appearance-none rounded-full bg-[#FFB3BA]"
                style={{ accentColor: '#FF6F91' }}
              />
              <div className="mt-4 rounded-2xl border border-[#FFD6DC] bg-white/80 p-4 text-sm font-semibold text-[#3A2E39] shadow-sm">
                <p className="mb-1">
                  Tailored for ages <span className="font-extrabold">{targetAge}</span>
                </p>
                <p className="text-xs font-medium text-[#7A5A5C]">
                  {describeAgeStyle(targetAge)}
                </p>
              </div>
            </div>
            <div className="mx-auto mt-8 w-full max-w-2xl rounded-[1.75rem] border-2 border-[#C3B5FF] bg-[#F6F3FF]/80 p-5 text-left shadow-[8px_8px_0_0_#A599E9]">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#C3B5FF] text-white shadow-inner">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div className="flex-1">
                  <h4 className="text-sm font-bold uppercase tracking-wide text-[#6C63FF]">Scene prompt ideas</h4>
                  <p className="text-xs font-semibold text-[#594144]/70">
                    Save these for later—after upload, head to the Uploads view to remix your photo with our favorite adventures.
                  </p>
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    {promptIdeas.map((idea) => (
                      <div
                        key={idea.id}
                        className="rounded-xl border-2 border-[#E5E0FF] bg-white/90 p-3"
                      >
                        <p className="text-sm font-semibold text-[#3A2E39]">{idea.title}</p>
                        <p className="mt-1 text-xs font-medium text-[#6C63FF]">{idea.description}</p>
                        <div className="mt-2 flex flex-wrap gap-1">
                          <span className="rounded-full border border-[#E5E0FF] bg-[#F6F3FF] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#6C63FF]">
                            {idea.packTitle}
                          </span>
                          {idea.packType === 'seasonal' && (
                            <span className="rounded-full border border-[#FFD166] bg-[#FFF3BF] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#AA6A00]">
                              Seasonal drop
                            </span>
                          )}
                          {idea.packType === 'community' && (
                            <span className="rounded-full border border-[#93C5FD] bg-[#DBEAFE] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#1D4ED8]">
                              Community pick
                            </span>
                          )}
                          {idea.tags?.[0] && (
                            <span className="rounded-full border border-[#FFB3BA] bg-[#FFE5EC] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#FF6F91]">
                              {idea.tags[0]}
                            </span>
                          )}
                          {idea.submittedBy && (
                            <span className="rounded-full border border-[#93C5FD] bg-[#DBEAFE] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#1D4ED8]">
                              From {idea.submittedBy}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        {(status === 'uploading' || status === 'processing') && (
          <>
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-[#FFD166] text-white shadow-inner">
              <Loader2 className="h-10 w-10 animate-spin" />
            </div>
            <h3 className="mb-3 text-2xl font-extrabold text-[#3A2E39]">
              {status === 'uploading' ? 'Uploading your images...' : 'Creating your coloring pages...'}
            </h3>
            <p className="mb-4 text-sm font-semibold text-[#7A5A5C]">
              Crafted with an age {targetAge} focus — {describeAgeStyle(targetAge)}
            </p>
          </>
        )}

        {status === 'completed' && (
          <>
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-[#55C6C0] text-white shadow-inner">
              <ImageIcon className="h-10 w-10" />
            </div>
            <h3 className="mb-3 text-2xl font-extrabold text-[#3A2E39]">
              {summary.completed === 1 ? 'Coloring page created!' : `${summary.completed} coloring pages created!`}
            </h3>
            <p className="mb-6 text-base font-semibold text-[#594144]">
              Your images have been processed and are now available in your dashboard
            </p>
            <p className="mb-6 text-sm font-semibold text-[#6C63FF]">
              Tip: switch to the Uploads tab to try scene prompts or generate variants from your new photo.
            </p>
            <button
              onClick={resetUploader}
              className="rounded-full border-4 border-[#FFB3BA] bg-[#FF6F91] px-6 py-3 font-semibold text-white shadow-[8px_8px_0_0_#f2557b] transition-transform hover:translate-y-[-2px]"
            >
              Upload More Images
            </button>
          </>
        )}

        {(status === 'partial' || status === 'error') && (
          <>
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-red-400 text-white shadow-inner">
              <Upload className="h-10 w-10" />
            </div>
            <h3 className="mb-3 text-2xl font-extrabold text-red-600">
              {status === 'partial'
                ? `${summary.completed} of ${summary.total} coloring pages created`
                : 'Something went wrong'}
            </h3>
            <div className="flex flex-wrap items-center justify-center gap-4">
              <button
                onClick={retryAllFailed}
                className="rounded-full border-4 border-[#FFB3BA] bg-[#FF6F91] px-6 py-3 font-semibold text-white shadow-[8px_8px_0_0_#f2557b] transition-transform hover:translate-y-[-2px]"
              >
                Retry failed
              </button>
              {status === 'partial' && onUploadComplete && (
                <button
                  onClick={finishWithFailures}
                  className="text-lg font-semibold text-[#3A2E39] underline-offset-4 hover:underline"
                >
                  Done
                </button>
              )}
              <button
                onClick={resetUploader}
                className="text-lg font-semibold text-[#FF6F91] underline-offset-4 hover:underline"
              >
                Start over
              </button>
            </div>
          </>
        )}

        {summary.total > 0 && (
          <div
            className="mx-auto mt-6 w-full max-w-xl text-left"
            onClick={(event) => event.stopPropagation()}
          >
            <p
              role="status"
              aria-live="polite"
              className="mb-2 text-center text-sm font-semibold text-[#594144]"
              data-testid="upload-summary"
            >
              {describeSummary(summary)}
            </p>
            {summary.total > 1 && (
              <div className="mx-auto mb-4 h-2 w-full max-w-xs rounded-full bg-white/60">
                <div
                  className="h-2 rounded-full bg-[#FF6F91] transition-all duration-300"
                  style={{ width: `${(summary.settled / summary.total) * 100}%` }}
                />
              </div>
            )}
            <ul aria-label="Upload queue" className="space-y-2">
              {items.map(item => (
                <li
                  key={item.id}
                  data-testid="upload-queue-item"
                  data-status={item.status}
                  className="flex items-center gap-3 rounded-xl border-2 border-white/70 bg-white/80 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-[#3A2E39]">{item.name}</p>
                    <p
                      className={`text-xs font-medium ${isFailedStatus(item.status) ? 'text-red-600' : 'text-[#7A5A5C]'}`}
                    >
                      {ITEM_STATUS_LABELS[item.status]}
                      {item.error && isFailedStatus(item.status) ? ` — ${item.error}` : ''}
                    </p>
                  </div>
                  {(item.status === 'uploading' || item.status === 'generating') && (
                    <Loader2 className="h-4 w-4 animate-spin text-[#FF6F91]" aria-hidden="true" />
                  )}
                  {canRetryItem(item) && (
                    <button
                      type="button"
                      onClick={() => void retryItem(item.id)}
                      aria-label={`Retry ${item.name}`}
                      className="flex items-center gap-1 rounded-full border-2 border-[#FFB3BA] px-3 py-1 text-xs font-semibold text-[#FF6F91] hover:bg-[#FFE6EB]"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      Retry
                    </button>
                  )}
                  {(canRemoveItem(item) || canCancelItem(item)) && (
                    <button
                      type="button"
                      onClick={() => removeItem(item.id)}
                      aria-label={`${canCancelItem(item) ? 'Cancel' : 'Remove'} ${item.name}`}
                      className="flex items-center gap-1 rounded-full border-2 border-[#E5E0FF] px-3 py-1 text-xs font-semibold text-[#594144] hover:bg-[#F6F3FF]"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                      {canCancelItem(item) ? 'Cancel' : 'Remove'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}