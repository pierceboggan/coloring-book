import { describe, it, expect } from 'vitest'
import {
  describeFailures,
  describeSummary,
  selectItemsToStart,
  summarizeQueue,
  type QueueItemStatus,
  type UploadQueueItem,
} from '@/lib/uploadQueue'

const makeItems = (...statuses: QueueItemStatus[]): UploadQueueItem[] =>
  statuses.map((status, index) => ({
    id: `item-${index}`,
    name: `photo-${index}.png`,
    file: new File(['x'], `photo-${index}.png`, { type: 'image/png' }),
    status,
  }))

describe('summarizeQueue', () => {
  it('is idle with no items', () => {
    expect(summarizeQueue([]).status).toBe('idle')
  })

  it('stays uploading while any file is queued or uploading', () => {
    expect(summarizeQueue(makeItems('queued', 'generating')).status).toBe('uploading')
    expect(summarizeQueue(makeItems('uploading', 'completed')).status).toBe('uploading')
  })

  it('stays processing while any generation is pending, even after other files finish', () => {
    const summary = summarizeQueue(makeItems('completed', 'generation_error', 'generating'))
    expect(summary.status).toBe('processing')
    expect(summary.isTerminal).toBe(false)
  })

  it('completes only when every file has a coloring page', () => {
    const summary = summarizeQueue(makeItems('completed', 'completed'))
    expect(summary.status).toBe('completed')
    expect(summary.isTerminal).toBe(true)
  })

  it('counts failed generations and uploads as terminal results', () => {
    const partial = summarizeQueue(makeItems('completed', 'generation_error', 'upload_error'))
    expect(partial.status).toBe('partial')
    expect(partial.isTerminal).toBe(true)
    expect(partial.failed).toBe(2)

    expect(summarizeQueue(makeItems('generation_error')).status).toBe('error')
  })
})

describe('selectItemsToStart', () => {
  it('respects the concurrency limit', () => {
    const items = makeItems('uploading', 'queued', 'queued', 'queued')
    expect(selectItemsToStart(items, 3).map(item => item.id)).toEqual(['item-1', 'item-2'])
    expect(selectItemsToStart(makeItems('uploading', 'uploading', 'queued'), 2)).toEqual([])
  })
})

describe('describeFailures / describeSummary', () => {
  it('names failed files by phase', () => {
    const message = describeFailures(makeItems('upload_error', 'generation_error', 'generation_error'))
    expect(message).toContain("We couldn't upload photo-0.png.")
    expect(message).toContain("We couldn't create coloring pages for: photo-1.png, photo-2.png.")
    expect(describeFailures(makeItems('completed'))).toBe('')
  })

  it('summarizes aggregate progress concisely', () => {
    expect(describeSummary(summarizeQueue(makeItems('completed', 'generating', 'generation_error')))).toBe(
      '1 of 3 ready · 1 generating · 1 failed'
    )
  })
})
