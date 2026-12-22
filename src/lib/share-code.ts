import { randomBytes } from 'node:crypto'

export function generateShareCode(): string {
  return randomBytes(16).toString('base64url')
}
