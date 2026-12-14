import { fileURLToPath } from 'node:url'

export async function bundle(entry: string, format: 'iife' | 'esm') {
  const { outputs } = await Bun.build({
    entrypoints: [fileURLToPath(new URL('../src/' + entry + '.ts', import.meta.url))],
    target: 'browser',
    format,
  })
  return outputs[0].text()
}
