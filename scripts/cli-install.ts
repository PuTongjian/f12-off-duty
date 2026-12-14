import { requireSuccess, run, trustFormula } from './brew-common.ts'

const args = process.argv.slice(2)
const extensionIdIndex = args.indexOf('--extension-id')
const extensionId = extensionIdIndex === -1 ? undefined : args[extensionIdIndex + 1]
if (!extensionId || !/^[a-p]{32}$/.test(extensionId)) {
  throw new Error('Usage: bun run cli:install --extension-id <32-character-chrome-extension-id>')
}

requireSuccess('brew', ['tap', 'PuTongjian/fod', 'https://github.com/PuTongjian/f12-off-duty.git'])
trustFormula('PuTongjian/fod/fod')
const installed = run('brew', ['list', '--versions', 'fod'], { capture: true })
if (installed.status !== 0 || !installed.stdout.trim()) {
  requireSuccess('brew', ['install', 'PuTongjian/fod/fod'])
}
requireSuccess('fod', ['setup', '--extension-id', extensionId])
