import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  generateColoringPage: vi.fn(),
  captureException: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: mocks.from },
}))

vi.mock('@/lib/openai', () => ({
  generateColoringPageWithCustomPrompt: mocks.generateColoringPage,
}))

vi.mock('@sentry/nextjs', () => ({
  captureException: mocks.captureException,
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: mocks.loggerError },
}))

import {
  createPromptRemixJob,
  getPromptRemixJob,
  processPromptRemixJob,
  PromptRemixAuthorizationError,
  PromptRemixInputError,
} from '@/lib/prompt-remix-jobs'

const imageUrl = 'https://project.supabase.co/storage/v1/object/public/images/uploads/source.png'
const imageId = 'image-1'
const userId = 'user-1'

function createQuery(table: string) {
  const filters: Array<[string, unknown]> = []
  let insertedRow: Record<string, unknown> | null = null
  let updateFields: Record<string, unknown> | null = null

  const query = {
    filters,
    select: vi.fn(() => query),
    insert: vi.fn((row: Record<string, unknown>) => {
      insertedRow = row
      return query
    }),
    update: vi.fn((fields: Record<string, unknown>) => {
      updateFields = fields
      return query
    }),
    eq: vi.fn((field: string, value: unknown) => {
      filters.push([field, value])
      return query
    }),
    maybeSingle: vi.fn(async () => {
      if (table === 'images') {
        return {
          data: {
            id: imageId,
            user_id: userId,
            original_url: imageUrl,
            variant_urls: [],
            variant_prompts: [],
          },
          error: null,
        }
      }

      return {
        data: {
          id: 'job-1',
          image_id: imageId,
          image_url: imageUrl,
          prompts: ['A garden'],
          results: [{
            prompt: 'A garden',
            status: 'queued',
            url: null,
            error: null,
            started_at: null,
            completed_at: null,
          }],
          status: 'queued',
          provider: null,
        },
        error: null,
      }
    }),
    single: vi.fn(async () => ({
      data: {
        ...(insertedRow ?? {}),
        ...updateFields,
        id: 'job-1',
        image_id: imageId,
        image_url: imageUrl,
        prompts: ['A garden'],
        results: [{
          prompt: 'A garden',
          status: 'succeeded',
          url: 'https://project.supabase.co/storage/v1/object/public/images/coloring-pages/result.png',
          error: null,
          started_at: null,
          completed_at: new Date().toISOString(),
        }],
        status: 'completed',
        provider: null,
      },
      error: null,
    })),
  }

  return query
}

describe('prompt remix job authorization', () => {
  const queries: ReturnType<typeof createQuery>[] = []
  let imageRow: { id: string; user_id: string; original_url: string }

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co')
    imageRow = { id: imageId, user_id: userId, original_url: imageUrl }
    queries.length = 0
    vi.clearAllMocks()
    mocks.from.mockImplementation((table: string) => {
      const query = createQuery(table)
      queries.push(query)

      if (table === 'images') {
        query.maybeSingle.mockImplementation(async () => ({
          data: { ...imageRow, variant_urls: [], variant_prompts: [] },
          error: null,
        }))
      }

      return query
    })
    mocks.generateColoringPage.mockResolvedValue(
      'https://project.supabase.co/storage/v1/object/public/images/coloring-pages/result.png'
    )
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('rejects a source image owned by another user without creating a job', async () => {
    imageRow.user_id = 'another-user'

    await expect(createPromptRemixJob({
      imageId,
      imageUrl,
      prompts: ['A garden'],
      userId,
    })).rejects.toBeInstanceOf(PromptRemixAuthorizationError)

    expect(mocks.from).toHaveBeenCalledTimes(1)
    expect(queries[0].insert).not.toHaveBeenCalled()
  })

  it('does not expose a job when its source image belongs to another user', async () => {
    imageRow.user_id = 'another-user'

    await expect(getPromptRemixJob('job-1', userId)).resolves.toBeNull()
  })

  it('rejects malformed and untrusted image URLs', async () => {
    imageRow.original_url = 'https://attacker.example/private.png'

    await expect(createPromptRemixJob({
      imageId,
      imageUrl: imageRow.original_url,
      prompts: ['A garden'],
      userId,
    })).rejects.toBeInstanceOf(PromptRemixInputError)

    imageRow.original_url = imageUrl
    await expect(createPromptRemixJob({
      imageId,
      imageUrl: 'https://attacker.example/private.png',
      prompts: ['A garden'],
      userId,
    })).rejects.toBeInstanceOf(PromptRemixInputError)

    expect(mocks.from).toHaveBeenCalledTimes(2)
    expect(queries.every(query => !query.insert.mock.calls.length)).toBe(true)
  })

  it('creates jobs with the verified source image URL and ID', async () => {
    await createPromptRemixJob({
      imageId,
      imageUrl,
      prompts: ['A garden'],
      userId,
    })

    expect(queries[0].filters).toContainEqual(['user_id', userId])
    expect(queries[1].insert).toHaveBeenCalledWith(expect.objectContaining({
      image_id: imageId,
      image_url: imageUrl,
      prompts: ['A garden'],
    }))
  })

  it('persists generated variants only through the authenticated owner filter', async () => {
    await processPromptRemixJob('job-1', userId)

    const variantUpdate = queries.find(query =>
      query.update.mock.calls.some(([fields]) => 'variant_urls' in fields)
    )

    expect(variantUpdate?.filters).toContainEqual(['id', imageId])
    expect(variantUpdate?.filters).toContainEqual(['user_id', userId])
    expect(mocks.generateColoringPage).toHaveBeenCalledWith(imageUrl, expect.any(String), {
      provider: undefined,
    })
  })
})
