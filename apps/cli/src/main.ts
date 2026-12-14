import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import {
  PROTOCOL_VERSION,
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
  } else {
    printUsage()
    process.exitCode = 2
  }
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
    hostStopped = response.ok && response.shutdown === true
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
    extension: hostResponse?.ok === true && hostResponse.extensionConnected,
    protocolVersion: hostResponse?.ok ? hostResponse.version : undefined,
    error: socketError,
  }
  if (json) {
    console.log(JSON.stringify(result))
  } else {
    console.log(`Chrome registration: ${result.registration ? 'ok' : 'missing'}`)
    console.log(`Native host: ${result.host ? 'connected' : socketError ?? 'not running'}`)
    console.log(`Extension: ${result.extension ? 'connected' : 'not connected'}`)
    console.log(`Protocol: ${result.protocolVersion ?? 'unavailable'}`)
  }
  if (!result.registration || !result.host || !result.extension) process.exitCode = 1
}

function printUsage() {
  console.error('Usage: fod <setup|unsetup|doctor>')
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
