import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  remove: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  deleteRow: vi.fn(),
  getSession: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: mocks.upload,
        remove: mocks.remove,
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
      }),
    },
    from: () => ({
      insert: (row: { name: string; original_url: string }) => ({
        select: () => ({ single: () => mocks.insert(row) }),
      }),
      update: (payload: unknown) => ({ eq: (_col: string, id: string) => mocks.update(id, payload) }),
      delete: () => ({ eq: (_col: string, id: string) => mocks.deleteRow(id) }),
    }),
    auth: { getSession: mocks.getSession },
  },
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-1' } }),
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: (_opts: unknown, cb: (span: { setAttribute: () => void }) => unknown) =>
    cb({ setAttribute: () => {} }),
  captureException: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import ImageUploader from '@/components/ImageUploader'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

const jsonResponse = (ok: boolean, body: unknown) => ({ ok, json: async () => body })
const successResponse = (name = 'page') => jsonResponse(true, { success: true, coloringPageUrl: `https://cdn.test/${name}.png` })

const fetchMock = vi.fn()

const makeFile = (name: string) => new File(['image-bytes'], name, { type: 'image/png' })

const selectFiles = (container: HTMLElement, files: File[]) => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files } })
}

const itemFor = (name: string) => {
  const item = screen.getByText(name).closest('li')
  if (!item) throw new Error(`No queue item for ${name}`)
  return item
}

const imageIdFor = (name: string) => `img-${name}`

describe('ImageUploader lifecycle', () => {
  beforeEach(() => {
    mocks.upload.mockReset().mockResolvedValue({ error: null })
    mocks.remove.mockReset().mockResolvedValue({ error: null })
    mocks.insert.mockReset().mockImplementation(async (row: { name: string; original_url: string }) => ({
      data: { id: imageIdFor(row.name), name: row.name, original_url: row.original_url },
      error: null,
    }))
    mocks.update.mockReset().mockResolvedValue({ error: null })
    mocks.deleteRow.mockReset().mockResolvedValue({ error: null })
    mocks.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: 'token' } } })
    fetchMock.mockReset().mockResolvedValue(successResponse())
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stays processing until generation finishes, then completes and notifies the parent', async () => {
    const generation = deferred<ReturnType<typeof successResponse>>()
    fetchMock.mockReturnValueOnce(generation.promise)
    const onUploadComplete = vi.fn()
    const { container } = render(<ImageUploader onUploadComplete={onUploadComplete} />)

    selectFiles(container, [makeFile('solo.png')])

    expect(await screen.findByText('Creating your coloring pages...')).toBeInTheDocument()
    expect(itemFor('solo.png')).toHaveAttribute('data-status', 'generating')
    expect(screen.queryByText('Coloring page created!')).not.toBeInTheDocument()

    await act(async () => {
      generation.resolve(successResponse('solo'))
    })

    expect(await screen.findByText('Coloring page created!')).toBeInTheDocument()
    expect(onUploadComplete).not.toHaveBeenCalled()
    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1), { timeout: 3000 })
  })

  it('keeps a multi-file batch processing while any generation is pending', async () => {
    const slow = deferred<ReturnType<typeof successResponse>>()
    fetchMock.mockResolvedValueOnce(successResponse('a')).mockReturnValueOnce(slow.promise)
    const { container } = render(<ImageUploader />)

    selectFiles(container, [makeFile('a.png'), makeFile('b.png')])

    await waitFor(() => expect(itemFor('a.png')).toHaveAttribute('data-status', 'completed'))
    expect(screen.getByText('Creating your coloring pages...')).toBeInTheDocument()
    expect(screen.getByTestId('upload-summary')).toHaveTextContent('1 of 2 ready · 1 generating')

    await act(async () => {
      slow.resolve(successResponse('b'))
    })

    expect(await screen.findByText('2 coloring pages created!')).toBeInTheDocument()
  })

  it('reports partial upload failures, keeps completed results, and retries only the failed file', async () => {
    mocks.upload.mockImplementation(async (_path: string, file: File) =>
      file.name === 'bad.png' ? { error: new Error('Storage unavailable') } : { error: null }
    )
    const onUploadComplete = vi.fn()
    const { container } = render(<ImageUploader onUploadComplete={onUploadComplete} />)

    selectFiles(container, [makeFile('good.png'), makeFile('bad.png')])

    expect(await screen.findByText('1 of 2 coloring pages created')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't upload bad.png.")
    expect(itemFor('good.png')).toHaveAttribute('data-status', 'completed')
    expect(itemFor('bad.png')).toHaveAttribute('data-status', 'upload_error')
    expect(onUploadComplete).not.toHaveBeenCalled()

    mocks.upload.mockResolvedValue({ error: null })
    fireEvent.click(within(itemFor('bad.png')).getByRole('button', { name: 'Retry bad.png' }))

    expect(await screen.findByText('2 coloring pages created!')).toBeInTheDocument()
    expect(mocks.insert).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1), { timeout: 3000 })
  })

  it('marks provider failures as terminal errors and records status error', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(false, { success: false, error: 'Provider rate limited' }))
    const { container } = render(<ImageUploader />)

    selectFiles(container, [makeFile('photo.png')])

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    expect(itemFor('photo.png')).toHaveAttribute('data-status', 'generation_error')
    expect(itemFor('photo.png')).toHaveTextContent('Provider rate limited')
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't create a coloring page for photo.png.")
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(imageIdFor('photo.png'), expect.objectContaining({ status: 'error' }))
    )
    expect(screen.queryByText('Creating your coloring pages...')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry photo.png' }))

    expect(await screen.findByText('Coloring page created!')).toBeInTheDocument()
    expect(mocks.update).toHaveBeenCalledWith(imageIdFor('photo.png'), expect.objectContaining({ status: 'processing' }))
    expect(mocks.insert).toHaveBeenCalledTimes(1)
  })

  it('marks API/session failures as terminal errors without calling the provider', async () => {
    mocks.getSession.mockResolvedValueOnce({ data: { session: null } })
    const { container } = render(<ImageUploader />)

    selectFiles(container, [makeFile('nosession.png')])

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    expect(itemFor('nosession.png')).toHaveTextContent('Missing authenticated session')
    expect(fetchMock).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(imageIdFor('nosession.png'), expect.objectContaining({ status: 'error' }))
    )
  })

  it('limits concurrent uploads and lets queued files be removed before they start', async () => {
    const uploads: Deferred<{ error: null }>[] = []
    mocks.upload.mockImplementation(() => {
      const next = deferred<{ error: null }>()
      uploads.push(next)
      return next.promise
    })
    const { container } = render(<ImageUploader />)

    selectFiles(container, ['1.png', '2.png', '3.png', '4.png'].map(makeFile))

    await waitFor(() => expect(uploads).toHaveLength(3))
    expect(itemFor('4.png')).toHaveAttribute('data-status', 'queued')

    fireEvent.click(screen.getByRole('button', { name: 'Remove 4.png' }))
    expect(screen.queryByText('4.png')).not.toBeInTheDocument()

    await act(async () => {
      uploads.forEach(upload => upload.resolve({ error: null }))
    })

    expect(await screen.findByText('3 coloring pages created!')).toBeInTheDocument()
    expect(mocks.upload).toHaveBeenCalledTimes(3)
  })

  it('cancels an in-flight upload and cleans up the stored object', async () => {
    const upload = deferred<{ error: null }>()
    mocks.upload.mockReturnValueOnce(upload.promise)
    const { container } = render(<ImageUploader />)

    selectFiles(container, [makeFile('cancel-me.png')])

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel cancel-me.png' }))
    expect(screen.queryByText('cancel-me.png')).not.toBeInTheDocument()

    await act(async () => {
      upload.resolve({ error: null })
    })

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1))
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
