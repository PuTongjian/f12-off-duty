import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { extensionIdFromRegistration, requireSuccess, run } from './brew-common.ts'

const registrationPath = join(
  homedir(),
  'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.f12offduty.host.json',
)

requireSuccess('brew', ['update'])
const registration = JSON.parse(await readFile(registrationPath, 'utf8')) as unknown
const extensionId = extensionIdFromRegistration(registration)
requireSuccess('fod', ['unsetup'])
requireSuccess('brew', ['upgrade', 'fod'])
requireSuccess('fod', ['setup', '--extension-id', extensionId])

let doctorSucceeded = false
for (let attempt = 0; attempt < 30; attempt += 1) {
  const doctor = run('fod', ['doctor'])
  if (doctor.status === 0) {
    doctorSucceeded = true
    break
  }
  await Bun.sleep(1000)
}
if (!doctorSucceeded) throw new Error('fod doctor did not succeed after the extension reconnected.')
