export type NetworkRules = { include: string[]; ignore: string[] }

export type CapturedBody =
  | 'pending' | 'none' | 'unavailable' | 'unsupported'
  | { text: string; truncated: boolean }

export type RequestRow = {
  id: number
  kind: 'fetch' | 'xhr'
  method: string
  url: string
  pageUrl: string
  startedAt: number
  status: number | null
}

export type RequestEntry = RequestRow & {
  request: CapturedBody
  response: CapturedBody
}

export type RequestOrder = 'asc' | 'desc'

export type RequestListQuery = {
  pageUrl?: string
  urlContains?: string
  order: RequestOrder
  /** Reuse a revision only when the query's filters and order are unchanged. */
  knownRevision?: number
}

export type RequestListResult =
  | { revision: number; rows?: undefined }
  | { revision: number; rows: RequestRow[] }

export type DocumentNetworkRecords = {
  list: (query: RequestListQuery) => RequestListResult
  remove: (id: number) => boolean
  clear: () => boolean
}

export type NetworkSnapshot =
  | { revision: number; rows?: undefined }
  | { revision: number; rows: RequestRow[]; selected: RequestEntry | null }

export type ReadSnapshot = (id: number | null, revision: number | null) => NetworkSnapshot
export type SetRules = (rules: NetworkRules) => boolean

export type NetworkRecordEdit = { type: 'remove'; id: number } | { type: 'clear' }
