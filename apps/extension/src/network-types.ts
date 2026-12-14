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

export type NetworkSnapshot =
  | { revision: number; rows?: undefined }
  | { revision: number; rows: RequestRow[]; selected: RequestEntry | null }

export type ReadSnapshot = (id: number | null, revision: number | null) => NetworkSnapshot
export type SetRules = (rules: NetworkRules) => boolean
