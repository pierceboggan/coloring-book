export type QueueItemStatus =
  | 'queued'
  | 'uploading'
  | 'generating'
  | 'completed'
  | 'upload_error'
  | 'generation_error'

export interface UploadQueueItem {
  id: string
  file: File
  name: string
  status: QueueItemStatus
  imageId?: string
  originalUrl?: string
  coloringPageUrl?: string
  error?: string
}

/**
 * Aggregate batch status derived from per-file states.
 * - `uploading`: at least one file is still queued or uploading
 * - `processing`: all uploads settled, at least one generation pending
 * - `completed`: every file produced a coloring page
 * - `partial`: terminal, with at least one success and one failure
 * - `error`: terminal, with no successes
 */
export type BatchStatus = 'idle' | 'uploading' | 'processing' | 'completed' | 'partial' | 'error'

export interface QueueSummary {
  total: number
  queued: number
  uploading: number
  generating: number
  completed: number
  uploadFailed: number
  generationFailed: number
  failed: number
  settled: number
  isTerminal: boolean
  status: BatchStatus
}

export const MAX_CONCURRENT_UPLOADS = 3

export function isFailedStatus(status: QueueItemStatus): boolean {
  return status === 'upload_error' || status === 'generation_error'
}

export function canRemoveItem(item: UploadQueueItem): boolean {
  return item.status === 'queued'
}

export function canCancelItem(item: UploadQueueItem): boolean {
  return item.status === 'uploading'
}

export function canRetryItem(item: UploadQueueItem): boolean {
  return isFailedStatus(item.status)
}

export function summarizeQueue(items: UploadQueueItem[]): QueueSummary {
  const count = (status: QueueItemStatus) => items.filter(item => item.status === status).length

  const total = items.length
  const queued = count('queued')
  const uploading = count('uploading')
  const generating = count('generating')
  const completed = count('completed')
  const uploadFailed = count('upload_error')
  const generationFailed = count('generation_error')
  const failed = uploadFailed + generationFailed
  const settled = completed + failed
  const isTerminal = total > 0 && settled === total

  let status: BatchStatus
  if (total === 0) {
    status = 'idle'
  } else if (queued > 0 || uploading > 0) {
    status = 'uploading'
  } else if (generating > 0) {
    status = 'processing'
  } else if (completed === total) {
    status = 'completed'
  } else if (completed > 0) {
    status = 'partial'
  } else {
    status = 'error'
  }

  return {
    total,
    queued,
    uploading,
    generating,
    completed,
    uploadFailed,
    generationFailed,
    failed,
    settled,
    isTerminal,
    status,
  }
}

/** Returns queued items that may start now without exceeding the upload concurrency limit. */
export function selectItemsToStart(
  items: UploadQueueItem[],
  limit: number = MAX_CONCURRENT_UPLOADS
): UploadQueueItem[] {
  const active = items.filter(item => item.status === 'uploading').length
  const slots = Math.max(0, limit - active)
  return items.filter(item => item.status === 'queued').slice(0, slots)
}

export function describeFailures(items: UploadQueueItem[]): string {
  const join = (list: UploadQueueItem[]) => list.map(item => item.name).join(', ')
  const uploadFailures = items.filter(item => item.status === 'upload_error')
  const generationFailures = items.filter(item => item.status === 'generation_error')
  const messages: string[] = []

  if (uploadFailures.length === 1) {
    messages.push(`We couldn't upload ${join(uploadFailures)}.`)
  } else if (uploadFailures.length > 1) {
    messages.push(`We couldn't upload these files: ${join(uploadFailures)}.`)
  }

  if (generationFailures.length === 1) {
    messages.push(`We couldn't create a coloring page for ${join(generationFailures)}.`)
  } else if (generationFailures.length > 1) {
    messages.push(`We couldn't create coloring pages for: ${join(generationFailures)}.`)
  }

  return messages.length > 0 ? `${messages.join(' ')} You can retry the failed files.` : ''
}

export function describeSummary(summary: QueueSummary): string {
  const parts = [`${summary.completed} of ${summary.total} ready`]
  if (summary.queued + summary.uploading > 0) {
    parts.push(`${summary.queued + summary.uploading} uploading`)
  }
  if (summary.generating > 0) {
    parts.push(`${summary.generating} generating`)
  }
  if (summary.failed > 0) {
    parts.push(`${summary.failed} failed`)
  }
  return parts.join(' · ')
}
