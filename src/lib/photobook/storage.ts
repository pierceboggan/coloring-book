import { randomUUID } from 'node:crypto'

export const PHOTOBOOK_STORAGE_BUCKET = 'photobooks'
export const PHOTOBOOK_SIGNED_URL_TTL_SECONDS = 5 * 60

const PHOTOBOOK_STORAGE_PATH_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i

export function createPhotobookStoragePath() {
  return `${randomUUID()}.pdf`
}

export function isPhotobookStoragePath(path: string) {
  return PHOTOBOOK_STORAGE_PATH_PATTERN.test(path)
}
