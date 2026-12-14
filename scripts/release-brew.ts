import { createHash } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { requireSuccess } from './brew-common.ts'

const version = process.argv[2]
if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error('Usage: bun run brew:release -- <version>')
}

const root = join(import.meta.dir, '..')
const outputDirectory = join(root, 'dist/brew')
const formulaPath = join(root, 'Formula/fod.rb')
await mkdir(outputDirectory, { recursive: true })
const checksums = new Map<string, string>()

for (const architecture of ['arm64', 'x64'] as const) {
  const executable = join(outputDirectory, `fod-darwin-${architecture}`)
  requireSuccess('bun', [
    'build', '--compile', `--target=bun-darwin-${architecture}`, '--define',
    `FOD_VERSION=${JSON.stringify(version)}`, join(root, 'apps/cli/src/main.ts'),
    '--outfile', executable,
  ])
  await chmod(executable, 0o755)
  const archive = join(outputDirectory, `fod-darwin-${architecture}.tar.gz`)
  await rm(archive, { force: true })
  requireSuccess('tar', ['-czf', archive, '-C', outputDirectory, `fod-darwin-${architecture}`])
  const bytes = Buffer.from(await Bun.file(archive).arrayBuffer())
  checksums.set(architecture, createHash('sha256').update(bytes).digest('hex'))
}

const formula = `# frozen_string_literal: true

# F12 Off Duty native messaging host.
class Fod < Formula
  desc "F12 Off Duty native messaging host"
  homepage "https://github.com/PuTongjian/f12-off-duty"

  arch = Hardware::CPU.arm? ? "arm64" : "x64"
  checksum = if Hardware::CPU.arm?
    "${checksums.get('arm64')}"
  else
    "${checksums.get('x64')}"
  end
  url "https://github.com/PuTongjian/f12-off-duty/releases/download/v${version}/fod-darwin-#{arch}.tar.gz"
  version "${version}"
  sha256 checksum

  def install
    bin.install Dir["fod-darwin-*"].first => "fod"
  end

  test do
    assert_match "Chrome registration:", shell_output("#{bin}/fod doctor 2>&1", 1)
  end
end
`
await writeFile(formulaPath, formula)
console.log(`Built release archives in ${outputDirectory} and updated ${formulaPath}.`)
