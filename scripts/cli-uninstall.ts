import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { requireSuccess, run } from './brew-common.ts'

const registrationPath = join(
  homedir(),
  'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.f12offduty.host.json',
)
const installed = run('brew', ['list', '--versions', 'fod'], { capture: true })
const fodAvailable = installed.status === 0 && installed.stdout.trim().length > 0
if (fodAvailable) {
  const versions = installed.stdout.trim().split(/\s+/).slice(1)
  const cellar = run('brew', ['--cellar', 'fod'], { capture: true })
  if (cellar.status !== 0 || versions.length === 0) throw new Error('Could not locate the installed fod binary.')
  const executablePath = join(cellar.stdout.trim(), versions.at(-1)!, 'bin/fod')
  requireSuccess(executablePath, ['unsetup'])
} else {
  try {
    const registration = JSON.parse(await readFile(registrationPath, 'utf8')) as { name?: unknown }
    if (registration.name === 'com.f12offduty.host') await rm(registrationPath)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
}

if (fodAvailable) requireSuccess('brew', ['uninstall', '--force', 'fod'])
