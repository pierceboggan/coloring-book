import { vi } from 'vitest'

export type QueryResult = { data: unknown; error: unknown }

export type RecordedQuery = {
  table: string
  op: 'select' | 'insert' | 'update' | 'delete'
  columns?: string
  payload?: unknown
  filters: Array<[string, ...unknown[]]>
}

export type QueryResolver = (query: RecordedQuery) => QueryResult

/**
 * Minimal chainable stand-in for the Supabase query builder. Every query is
 * recorded so tests can assert which filters were applied, and resolved via
 * the provided resolver when awaited (or when `.single()`/`.maybeSingle()` is called).
 */
export function createSupabaseQueryMock() {
  const queries: RecordedQuery[] = []
  let resolver: QueryResolver = () => ({ data: null, error: null })

  const from = vi.fn((table: string) => {
    const query: RecordedQuery = { table, op: 'select', filters: [] }
    queries.push(query)

    const resolve = () => Promise.resolve(resolver(query))

    const builder: Record<string, unknown> = {
      select: (columns?: string) => {
        if (query.op === 'select') query.columns = columns
        return builder
      },
      insert: (payload: unknown) => {
        query.op = 'insert'
        query.payload = payload
        return builder
      },
      update: (payload: unknown) => {
        query.op = 'update'
        query.payload = payload
        return builder
      },
      delete: () => {
        query.op = 'delete'
        return builder
      },
      single: resolve,
      maybeSingle: resolve,
      then: (onFulfilled: (value: QueryResult) => unknown, onRejected?: (reason: unknown) => unknown) =>
        resolve().then(onFulfilled, onRejected),
    }

    for (const method of ['eq', 'in', 'order', 'limit']) {
      builder[method] = (...args: unknown[]) => {
        query.filters.push([method, ...args])
        return builder
      }
    }

    return builder
  })

  return {
    from,
    queries,
    setResolver(next: QueryResolver) {
      resolver = next
    },
    reset() {
      queries.length = 0
      resolver = () => ({ data: null, error: null })
    },
  }
}

export function filterValue(query: RecordedQuery, method: string, column: string): unknown {
  const match = query.filters.find(([name, col]) => name === method && col === column)
  return match ? match[2] : undefined
}
