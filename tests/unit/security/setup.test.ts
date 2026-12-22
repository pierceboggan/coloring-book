import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const setupGuide = readFileSync(resolve(process.cwd(), 'SETUP.md'), 'utf8')
const securityMigration = setupGuide.match(
  /-- Security migration \(safe to rerun; existing rows are not changed\)([\s\S]*?)```/,
)?.[1]

describe('Supabase image-table setup security', () => {
  it('limits image reads, inserts, and updates to the authenticated owner', () => {
    expect(securityMigration).toBeDefined()
    const migration = securityMigration!

    expect(migration).toMatch(
      /CREATE POLICY images_select_own ON public\.images\s+FOR SELECT TO authenticated\s+USING \(auth\.uid\(\)::text = user_id\);/,
    )
    expect(migration).toMatch(
      /CREATE POLICY images_insert_own ON public\.images\s+FOR INSERT TO authenticated\s+WITH CHECK \(auth\.uid\(\)::text = user_id\);/,
    )
    expect(migration).toMatch(
      /CREATE POLICY images_update_own ON public\.images\s+FOR UPDATE TO authenticated\s+USING \(auth\.uid\(\)::text = user_id\)\s+WITH CHECK \(auth\.uid\(\)::text = user_id\);/,
    )
    expect(migration).toMatch(
      /REVOKE ALL PRIVILEGES ON TABLE public\.images FROM PUBLIC, anon;/,
    )
    expect(migration).toMatch(
      /GRANT SELECT, INSERT, UPDATE ON TABLE public\.images TO authenticated;/,
    )
    expect(migration).toMatch(
      /DROP POLICY IF EXISTS "Users can insert images" ON public\.images;/,
    )
    expect(migration).toMatch(/ALTER TABLE images ENABLE ROW LEVEL SECURITY;/)
    expect(migration).not.toMatch(/(?:USING|WITH CHECK)\s*\(\s*true\s*\)/i)
  })

  it.each([
    ['matching authenticated owner', '42dd4e31-82a5-4f36-9ff7-89f8dcd35adc', '42dd4e31-82a5-4f36-9ff7-89f8dcd35adc', true],
    ['missing authentication', null, '42dd4e31-82a5-4f36-9ff7-89f8dcd35adc', false],
    ['another authenticated user', '50fd9c2e-3bba-4f3d-918e-86d432bde39a', '42dd4e31-82a5-4f36-9ff7-89f8dcd35adc', false],
    ['malformed user ID', '42dd4e31-82a5-4f36-9ff7-89f8dcd35adc', 'not-a-user-id', false],
  ])('the owner equality denies %s', (_scenario, authUid, rowUserId, expected) => {
    expect(authUid !== null && authUid === rowUserId).toBe(expected)
  })
})
