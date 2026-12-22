import * as Sentry from '@sentry/nextjs'

import { generateColoringPageWithCustomPrompt, ImageGenerationProvider } from '@/lib/openai'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'
import {
  type PromptRemixJob,
  type PromptRemixJobResult,
  type PromptRemixJobResultStatus,
} from '@/types/prompt-remix'

const JOB_TABLE = 'prompt_remix_jobs'

interface CreatePromptRemixJobInput {
  imageId: string
  imageUrl: string
  prompts: string[]
  provider?: ImageGenerationProvider
  userId: string
}

export class PromptRemixAuthorizationError extends Error {
  constructor() {
    super('Image not found or not owned by the authenticated user')
    this.name = 'PromptRemixAuthorizationError'
  }
}

export class PromptRemixInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PromptRemixInputError'
  }
}

interface PromptRemixSourceImage {
  id: string
  user_id: string
  original_url: string
}

function buildResultSkeleton(prompts: string[]): PromptRemixJobResult[] {
  return prompts.map(prompt => ({
    prompt,
    status: 'queued',
    url: null,
    error: null,
    started_at: null,
    completed_at: null,
  }))
}

function buildCombinedPrompt(prompt: string) {
  return `Transform this reference photo into a fresh black and white coloring book page. Keep the same people, pets, and unique accessories recognizable while placing them in the following new scene: ${prompt}. Maintain playful, family-friendly line art with bold outlines, no shading or color fills, and a clean white background. Ensure proportions remain consistent with the original photo.`
}

function isTrustedImageUrl(imageUrl: string): boolean {
  try {
    const configuredSupabaseUrl = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    const sourceUrl = new URL(imageUrl)
    const storagePrefix = `${configuredSupabaseUrl.pathname.replace(/\/+$/, '')}/storage/v1/object/public/images/`
    const allowInsecureLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(configuredSupabaseUrl.hostname)

    return sourceUrl.origin === configuredSupabaseUrl.origin
      && sourceUrl.protocol === (allowInsecureLocalhost ? configuredSupabaseUrl.protocol : 'https:')
      && !sourceUrl.username
      && !sourceUrl.password
      && !sourceUrl.search
      && !sourceUrl.hash
      && sourceUrl.pathname.startsWith(storagePrefix)
      && sourceUrl.pathname.length > storagePrefix.length
  } catch {
    return false
  }
}

async function getOwnedSourceImage(imageId: string, userId: string): Promise<PromptRemixSourceImage> {
  const { data, error } = await supabaseAdmin
    .from('images')
    .select('id, user_id, original_url')
    .eq('id', imageId)
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    throw error
  }

  if (!data || data.user_id !== userId) {
    throw new PromptRemixAuthorizationError()
  }

  if (!isTrustedImageUrl(data.original_url)) {
    throw new PromptRemixInputError('Image URL must point to the configured Supabase images bucket')
  }

  return data
}

async function updateJobFields(jobId: string, imageId: string, fields: Record<string, unknown>) {
  const { error } = await supabaseAdmin
    .from(JOB_TABLE)
    .update(fields)
    .eq('id', jobId)
    .eq('image_id', imageId)

  if (error) {
    throw error
  }
}

export async function createPromptRemixJob({
  imageId,
  imageUrl,
  prompts,
  provider,
  userId,
}: CreatePromptRemixJobInput): Promise<PromptRemixJob> {
  const image = await getOwnedSourceImage(imageId, userId)

  if (imageUrl !== image.original_url) {
    throw new PromptRemixInputError('Image URL does not match the selected image')
  }

  const initialResults = buildResultSkeleton(prompts)

  const { data, error } = await supabaseAdmin
    .from(JOB_TABLE)
    .insert({
      image_id: image.id,
      image_url: image.original_url,
      status: 'queued',
      prompts,
      results: initialResults,
      provider: provider ?? null,
    })
    .select()
    .single()

  if (error) {
    throw error
  }

  return data as PromptRemixJob
}

export async function getPromptRemixJob(jobId: string, userId: string): Promise<PromptRemixJob | null> {
  const { data, error } = await supabaseAdmin
    .from(JOB_TABLE)
    .select('*')
    .eq('id', jobId)
    .maybeSingle()

  if (error) {
    throw error
  }

  if (!data) {
    return null
  }

  const job = data as PromptRemixJob

  if (!job.image_id) {
    return null
  }

  const { data: image, error: imageError } = await supabaseAdmin
    .from('images')
    .select('id, user_id, original_url')
    .eq('id', job.image_id)
    .eq('user_id', userId)
    .maybeSingle()

  if (imageError) {
    throw imageError
  }

  if (
    !image
    || image.user_id !== userId
    || !isTrustedImageUrl(image.original_url)
    || job.image_url !== image.original_url
  ) {
    return null
  }

  return job
}

async function persistVariantToImage(
  imageId: string,
  userId: string,
  prompt: string,
  url: string,
  accumulator: { urls: string[]; prompts: string[] }
) {
  if (accumulator.urls.includes(url)) {
    return
  }

  accumulator.urls.push(url)
  accumulator.prompts.push(prompt)

  const { error } = await supabaseAdmin
    .from('images')
    .update({
      variant_urls: accumulator.urls,
      variant_prompts: accumulator.prompts,
    })
    .eq('id', imageId)
    .eq('user_id', userId)

  if (error) {
    logger.error('Failed to persist variant for image', { error, imageId })
    Sentry.captureException(error)
  }
}

function shouldSkipStatus(status: PromptRemixJobResultStatus) {
  return status === 'succeeded'
}

export async function processPromptRemixJob(jobId: string, userId: string): Promise<PromptRemixJob | null> {
  const job = await getPromptRemixJob(jobId, userId)

  if (!job) {
    return null
  }

  const imageId = job.image_id

  if (!imageId) {
    return null
  }

  if (job.status === 'processing') {
    return job
  }

  if (job.status === 'completed') {
    return job
  }

  const results = job.results?.length ? [...job.results] : buildResultSkeleton(job.prompts)

  if (!job.results?.length) {
    try {
      await updateJobFields(job.id, imageId, { results })
    } catch (error) {
      logger.error('Failed to initialize job results', { error, jobId: job.id })
      Sentry.captureException(error)
    }
  }

  try {
    await updateJobFields(job.id, imageId, {
      status: 'processing',
      started_at: job.started_at ?? new Date().toISOString(),
      error_message: null,
    })
  } catch (error) {
    logger.error('Failed to mark job as processing', { error, jobId: job.id })
    Sentry.captureException(error)
    return job
  }

  let variantAccumulator: { urls: string[]; prompts: string[] } | null = null

  const { data: imageRecord, error: fetchError } = await supabaseAdmin
    .from('images')
    .select('variant_urls, variant_prompts')
    .eq('id', imageId)
    .eq('user_id', userId)
    .maybeSingle()

  if (fetchError) {
    logger.error('Failed to load existing variants for job', {
      error: fetchError,
      jobId: job.id,
    })
    Sentry.captureException(fetchError)
  } else if (imageRecord) {
    variantAccumulator = {
      urls: Array.isArray(imageRecord.variant_urls) ? [...imageRecord.variant_urls] : [],
      prompts: Array.isArray(imageRecord.variant_prompts) ? [...imageRecord.variant_prompts] : [],
    }
  }

  const errors: string[] = []

  for (let index = 0; index < results.length; index += 1) {
    const current = results[index]

    if (shouldSkipStatus(current.status)) {
      continue
    }

    const startedAt = new Date().toISOString()
    results[index] = {
      ...current,
      status: 'processing',
      error: null,
      started_at: startedAt,
      completed_at: null,
    }

    try {
      await updateJobFields(job.id, imageId, { results })
    } catch (error) {
      logger.error('Failed to update job progress', { error, jobId: job.id })
      Sentry.captureException(error)
    }

    try {
      const combinedPrompt = buildCombinedPrompt(current.prompt)
      const provider = job.provider && typeof job.provider === 'string' ? (job.provider as ImageGenerationProvider) : undefined
      const coloringPageUrl = await generateColoringPageWithCustomPrompt(job.image_url, combinedPrompt, {
        provider,
      })

      results[index] = {
        ...results[index],
        status: 'succeeded',
        url: coloringPageUrl,
        completed_at: new Date().toISOString(),
      }

      await updateJobFields(job.id, imageId, { results })

      if (coloringPageUrl && variantAccumulator) {
        await persistVariantToImage(imageId, userId, current.prompt, coloringPageUrl, variantAccumulator)
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to generate prompt remix variant.'

      results[index] = {
        ...results[index],
        status: 'failed',
        error: message,
        completed_at: new Date().toISOString(),
      }

      errors.push(`${current.prompt}: ${message}`)

      try {
        await updateJobFields(job.id, imageId, { results })
      } catch (updateError) {
        logger.error('Failed to store error result for prompt remix job', {
          error: updateError,
          jobId: job.id,
        })
        Sentry.captureException(updateError)
      }

      logger.error('Prompt remix generation failed', { error, jobId: job.id })
      Sentry.captureException(error)
    }
  }

  const finalStatus = results.every(result => result.status === 'succeeded') ? 'completed' : 'failed'

  const { data: finalJob, error: finalizeError } = await supabaseAdmin
    .from(JOB_TABLE)
    .update({
      status: finalStatus,
      results,
      completed_at: new Date().toISOString(),
      error_message: errors.length ? errors.join('\n') : null,
    })
    .eq('id', job.id)
    .eq('image_id', imageId)
    .select()
    .single()

  if (finalizeError) {
    logger.error('Failed to finalize prompt remix job', {
      error: finalizeError,
      jobId: job.id,
    })
    Sentry.captureException(finalizeError)
    return {
      ...job,
      status: finalStatus,
      results,
      error_message: errors.length ? errors.join('\n') : null,
    }
  }

  return finalJob as PromptRemixJob
}
