import { spawnSync } from 'node:child_process'

export function run(command: string, args: string[], options: { capture?: boolean } = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
  })
  if (result.error) throw result.error
  return result
}

export function requireSuccess(command: string, args: string[]) {
  const result = run(command, args)
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status ?? 'unknown'}.`)
  }
}

export function trustFormula(formula: string) {
  const support = run('brew', ['help', 'trust'], { capture: true })
  if (support.status === 0) requireSuccess('brew', ['trust', '--formula', formula])
}

export function extensionIdFromRegistration(registration: unknown) {
  const origins = (registration as { allowed_origins?: unknown } | null)?.allowed_origins
  const origin = Array.isArray(origins) ? origins[0] : undefined
  if (typeof origin !== 'string') throw new Error('Chrome native host registration has no extension origin.')
  const match = /^chrome-extension:\/\/([a-p]{32})\/$/.exec(origin)
  if (!match) throw new Error('Chrome native host registration has an invalid extension origin.')
  return match[1]
}
