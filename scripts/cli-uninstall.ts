import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { requireSuccess, run } from './brew-common.ts'

const registrationPath = join(
  homedir(),
  'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.f12offduty.host.json',
)
const fodAvailable = run('brew', ['list', '--versions', 'fod'], { capture: true }).status === 0
if (fodAvailable) {
  requireSuccess('fod', ['unsetup'])
} else {
  try {
    const registration = JSON.parse(await readFile(registrationPath, 'utf8')) as { name?: unknown }
    if (registration.name === 'com.f12offduty.host') await rm(registrationPath)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
}

if (fodAvailable) requireSuccess('brew', ['uninstall', 'fod'])
