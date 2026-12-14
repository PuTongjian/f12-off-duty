import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const NATIVE_HOST_NAME = 'com.f12offduty.host'
export const CHROME_NATIVE_HOST_DIRECTORY = 'Library/Application Support/Google/Chrome/NativeMessagingHosts'

type InstallOptions = {
  home: string
  extensionId: string
  executablePath: string
}
type UninstallOptions = {
  home: string
}

export function getRegistrationPaths(home: string) {
  const directory = join(home, CHROME_NATIVE_HOST_DIRECTORY)
  return {
    directory,
    path: join(directory, NATIVE_HOST_NAME + '.json'),
  }
}

export async function installHost({ home, extensionId, executablePath }: InstallOptions) {
  if (!/^[a-p]{32}$/.test(extensionId)) {
    throw new Error('Invalid Chrome extension ID.')
  }
  if (!executablePath.startsWith('/')) {
    throw new Error('Native host executable path must be absolute.')
  }

  const { directory, path } = getRegistrationPaths(home)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700)

  try {
    const current = JSON.parse(await readFile(path, 'utf8')) as { name?: unknown }
    if (current.name !== NATIVE_HOST_NAME) {
      throw new Error('A different native host already uses the F12 Off Duty registration file.')
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('different native host')) throw error
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new Error('The existing F12 Off Duty native host registration is invalid.')
    }
  }

  const temporaryPath = join(directory, `.${NATIVE_HOST_NAME}.${randomUUID()}.tmp`)
  const manifest = {
    name: NATIVE_HOST_NAME,
    description: 'F12 Off Duty local request inspector',
    path: executablePath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }

  try {
    await writeFile(temporaryPath, JSON.stringify(manifest, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
    await rename(temporaryPath, path)
  } finally {
    await rm(temporaryPath, { force: true })
  }

  return { directory, path }
}

export async function uninstallHost({ home }: UninstallOptions) {
  const { directory, path } = getRegistrationPaths(home)
  try {
    const registration = JSON.parse(await readFile(path, 'utf8')) as { name?: unknown }
    if (registration.name !== NATIVE_HOST_NAME) return false
    await rm(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw new Error('The F12 Off Duty native host registration is invalid.')
  }
}
