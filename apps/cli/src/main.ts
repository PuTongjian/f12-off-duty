import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import {
  PROTOCOL_VERSION,
  type RequestErrorCode,
  type SocketQuery,
  type SocketResponse,
} from '@fod/protocol'
import { runNativeHost } from './host/native-host.ts'
import { requestHost } from './host/socket-client.ts'
import {
  getRegistrationPaths,
  installHost,
  NATIVE_HOST_NAME,
  uninstallHost,
} from './install/chrome-host.ts'

async function main() {
  const args = process.argv.slice(1)
  if (args[0] === import.meta.filename) args.shift()
  if (args[0] === '--version' || args[0] === '-v') {
    console.log(cliVersion())
    return
  }
  if (/^chrome-extension:\/\//.test(args[0] ?? '')) {
    await runNativeHost({
      home: process.env.HOME ?? '',
      extensionOrigin: args[0],
      input: process.stdin,
      output: process.stdout,
    })
    return
  }

  const [command, ...commandArgs] = args
  if (command === 'setup') {
    await setup(commandArgs)
  } else if (command === 'unsetup') {
    await unsetup()
  } else if (command === 'doctor') {
    await doctor(commandArgs.includes('--json'))
  } else if (command === 'requests' && commandArgs[0] === 'list') {
    await listRequests(commandArgs.slice(1))
  } else if (command === 'requests' && commandArgs[0] === 'show') {
    await showRequest(commandArgs.slice(1))
  } else {
    printUsage()
    process.exitCode = 2
  }
}

async function listRequests(args: string[]) {
  if (!args.includes('--json')) throw new Error('Usage: fod requests list --json [--page-url <url>] [--url <substring>] [--order asc|desc]')
  const option = (name: string) => {
    const index = args.indexOf(name)
    return index < 0 ? undefined : args[index + 1]
  }
  const pageUrl = option('--page-url')
  const url = option('--url')
  const order = option('--order') ?? 'desc'
  if (args.includes('--page-url') && !pageUrl || args.includes('--url') && url === undefined ||
      (order !== 'asc' && order !== 'desc') || args.some((arg) => !['--json', '--page-url', pageUrl, '--url', url, '--order', option('--order')].includes(arg))) {
    throw new Error('Invalid requests list options.')
  }
  const response = await queryRequests({ command: 'requests-list', pageUrl, url, order })
  if (!response) return
  if (!('type' in response) || response.type !== 'requests-list-result') {
    printRequestError('invalid-request', 'The host returned an unexpected response.')
    return
  }
  console.log(JSON.stringify({ pageUrl: response.pageUrl, match: response.match, requests: response.requests }))
}

async function showRequest(args: string[]) {
  const [ref, format] = args
  if (args.length !== 2 || !ref || ref.startsWith('-') || format !== '--json') {
    printRequestError('invalid-request', 'Usage: fod requests show <ref> --json')
    return
  }
  const response = await queryRequests({ command: 'requests-show', ref })
  if (!response) return
  if (!('type' in response) || response.type !== 'requests-show-result') {
    printRequestError('invalid-request', 'The host returned an unexpected response.')
    return
  }
  console.log(JSON.stringify({ pageUrl: response.pageUrl, match: response.match, request: response.request }))
}

async function queryRequests(query: SocketQuery) {
  try {
    const response = await requestHost({
      home: process.env.HOME ?? '',
      request: { version: PROTOCOL_VERSION, id: randomUUID(), ...query },
    })
    if (response.ok) return response
    printRequestError(response.error, response.message)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    const errorCode = code === 'ENOENT' || code === 'ECONNREFUSED' ? 'extension-not-connected'
      : error instanceof Error && error.message.includes('protocol version') ? 'protocol-version'
        : error instanceof Error && error.message.includes('timed out') ? 'timeout' : 'host-not-ready'
    printRequestError(errorCode, error instanceof Error ? error.message : String(error))
  }
}

function printRequestError(error: RequestErrorCode, message: string) {
  console.log(JSON.stringify({ error, message }))
  process.exitCode = 1
}

async function setup(args: string[]) {
  const extensionIdIndex = args.indexOf('--extension-id')
  const extensionId = extensionIdIndex === -1 ? undefined : args[extensionIdIndex + 1]
  if (!extensionId) {
    throw new Error('Usage: fod setup --extension-id <chrome-extension-id>')
  }
  if (!isAbsolute(process.execPath)) {
    throw new Error('The fod executable path must be absolute.')
  }
  if (basename(process.execPath) !== 'fod') {
    throw new Error('Build the standalone fod executable before registering the native host.')
  }

  const brewPrefix = Bun.spawnSync(['brew', '--prefix', 'fod'], { stdout: 'pipe', stderr: 'ignore' })
  const brewPrefixPath = brewPrefix.stdout.toString().trim()
  const brewExecutable = brewPrefix.exitCode === 0 && brewPrefixPath
    ? join(brewPrefixPath, 'bin/fod')
    : process.execPath
  const registration = await installHost({
    home: process.env.HOME ?? '',
    extensionId,
    executablePath: brewExecutable,
  })
  console.log(`Registered ${NATIVE_HOST_NAME} at ${registration.path}`)
}

async function unsetup() {
  const home = process.env.HOME ?? ''
  let hostStopped = false
  try {
    const response = await requestHost({
      home,
      request: { version: PROTOCOL_VERSION, id: randomUUID(), command: 'shutdown' },
      timeoutMs: 500,
    })
    hostStopped = response.ok && 'shutdown' in response && response.shutdown === true
  } catch {
    // The native host is already stopped when its Unix socket is unavailable.
  }
  const removed = await uninstallHost({ home })
  console.log(removed ? 'Removed native host registration.' : 'No native host registration found.')
  if (hostStopped) console.log('Stopped the connected native host.')
}

async function doctor(json: boolean) {
  const home = process.env.HOME ?? ''
  const { path } = getRegistrationPaths(home)
  let registration: { name?: unknown; path?: unknown; allowed_origins?: unknown } | undefined
  try {
    registration = JSON.parse(await readFile(path, 'utf8'))
  } catch {}
  const registered = registration?.name === NATIVE_HOST_NAME &&
    typeof registration.path === 'string' &&
    isAbsolute(registration.path) &&
    Array.isArray(registration.allowed_origins) &&
    registration.allowed_origins.length === 1 &&
    typeof registration.allowed_origins[0] === 'string' &&
    /^chrome-extension:\/\/[a-p]{32}\/$/.test(registration.allowed_origins[0])

  let hostResponse: SocketResponse | undefined
  let socketError: string | undefined
  if (registered) {
    try {
      hostResponse = await requestHost({
        home,
        request: { version: PROTOCOL_VERSION, id: randomUUID(), command: 'health' },
      })
      if (!hostResponse.ok) socketError = hostResponse.message
    } catch (error) {
      socketError = error instanceof Error ? error.message : String(error)
    }
  }

  const result = {
    registration: registered,
    host: hostResponse?.ok === true,
    extension: hostResponse?.ok === true && 'extensionConnected' in hostResponse && hostResponse.extensionConnected,
    hostVersion: hostResponse?.ok === true && 'hostVersion' in hostResponse ? hostResponse.hostVersion : undefined,
    protocolVersion: hostResponse?.ok ? hostResponse.version : undefined,
    error: socketError,
  }
  if (json) {
    console.log(JSON.stringify(result))
  } else {
    console.log(`Chrome registration: ${result.registration ? 'ok' : 'missing'}`)
    console.log(`Native host: ${result.host ? 'connected' : socketError ?? 'not running'}`)
    console.log(`Extension: ${result.extension ? 'connected' : 'not connected'}`)
    console.log(`Host version: ${result.hostVersion ?? 'unavailable'}`)
    console.log(`Protocol: ${result.protocolVersion ?? 'unavailable'}`)
  }
  if (!result.registration || !result.host || !result.extension) process.exitCode = 1
}

function printUsage() {
  console.error('Usage: fod [--version] <setup|unsetup|doctor|requests list|requests show>')
}

function cliVersion() {
  return typeof FOD_VERSION === 'string' ? FOD_VERSION : 'development'
}

declare const FOD_VERSION: string

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
