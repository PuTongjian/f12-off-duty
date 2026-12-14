import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const output = join(import.meta.dir, '../dist/fod')
await mkdir(join(import.meta.dir, '../dist'), { recursive: true })
const result = Bun.spawnSync([
  process.execPath,
  'build',
  '--compile',
  '--define',
  'FOD_VERSION="development"',
  join(import.meta.dir, 'main.ts'),
  '--outfile',
  output,
], {
  cwd: join(import.meta.dir, '../dist'),
  stdout: 'inherit',
  stderr: 'inherit',
})
if (result.exitCode !== 0) throw new Error('Could not build the fod executable.')
