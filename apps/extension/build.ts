import { watch } from 'node:fs'
import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'

const root = import.meta.dir
const outdir = join(root, 'dist')
const publicDir = join(root, 'public')
const sourceDir = join(root, 'src')

async function build() {
  const groups = [
    { format: 'iife', entries: ['network-capture', 'network-rule-sync', 'network-panel'], minify: false },
    { format: 'esm', entries: ['service-worker', 'options', 'offscreen'], minify: false },
    { format: 'esm', entries: ['network-panel-app'], minify: true },
  ] as const

  const bundles = await Promise.all(groups.map(({ format, entries, minify }) => Bun.build({
    entrypoints: entries.map((name) => join(sourceDir, name + (name === 'network-panel-app' ? '.tsx' : '.ts'))),
    target: 'browser',
    format,
    minify,
    define: minify ? { 'process.env.NODE_ENV': '"production"' } : undefined,
  })))
  const failed = bundles.find((bundle) => !bundle.success)
  if (failed) throw new AggregateError(failed.logs, 'Could not build extension')

  await rm(outdir, { recursive: true, force: true })
  await cp(publicDir, outdir, { recursive: true })
  await Promise.all(bundles.flatMap(({ outputs }) =>
    outputs.map((output) => Bun.write(join(outdir, output.path), output)),
  ))
  console.log('Built extension in apps/extension/dist')
}

if (process.argv.includes('--watch')) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastBuild = build().catch((error) => console.error(error))
  const rebuild = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      lastBuild = lastBuild.then(build).catch((error) => console.error(error))
    }, 75)
  }

  for (const dir of [sourceDir, publicDir]) watch(dir, { recursive: true }, rebuild)
} else {
  await build()
}
