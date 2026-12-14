import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { extensionIdFromRegistration, requireSuccess, run, trustFormula } from './brew-common.ts'

const registrationPath = join(
  homedir(),
  'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.f12offduty.host.json',
)

requireSuccess('brew', ['update'])
const registration = JSON.parse(await readFile(registrationPath, 'utf8')) as unknown
const extensionId = extensionIdFromRegistration(registration)
requireSuccess('fod', ['unsetup'])
trustFormula('PuTongjian/fod/fod')
requireSuccess('brew', ['upgrade', 'fod'])
requireSuccess('fod', ['setup', '--extension-id', extensionId])

const installed = run('brew', ['list', '--versions', 'fod'], { capture: true })
if (installed.status !== 0) throw new Error('Could not read the installed fod version.')
const installedVersion = installed.stdout.trim().split(/\s+/).at(-1)
if (!installedVersion || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(installedVersion)) {
  throw new Error('Homebrew returned an invalid fod version.')
}

let doctorSucceeded = false
let runningVersion: string | undefined
for (let attempt = 0; attempt < 30; attempt += 1) {
  const doctor = run('fod', ['doctor', '--json'], { capture: true })
  if (doctor.status === 0) {
    const result = JSON.parse(doctor.stdout) as { hostVersion?: unknown }
    runningVersion = typeof result.hostVersion === 'string' ? result.hostVersion : undefined
  }
  if (doctor.status === 0 && runningVersion === installedVersion) {
    doctorSucceeded = true
    break
  }
  await Bun.sleep(1000)
}
if (!doctorSucceeded) {
  throw new Error(`fod host version ${runningVersion ?? 'unavailable'} did not match the installed version ${installedVersion}.`)
}
