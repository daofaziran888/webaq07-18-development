// Node 文件系统适配：把 proof-releases 印次目录接到诊断核心的 ReleaseProvider / FileReader。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export async function loadReceipt(releaseRoot, edition) {
  const root = resolve(join(releaseRoot, edition))
  const receiptPath = join(root, 'private', 'receipt.json')
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
  if (receipt.edition !== edition) {
    throw new Error(`回执印次 ${receipt.edition} 与目录名 ${edition} 不一致`)
  }
  return { root, receipt }
}

export async function releaseProvider(releaseRoot) {
  return async (edition, item) => {
    const { root, receipt } = await loadReceipt(releaseRoot, edition)
    const scriptBytes = await readFile(join(root, 'public', item.location.file))
    const mapEntry = receipt.maps.find((entry) => entry.path === `${item.location.file}.map`)
    const mapBytes = mapEntry ? await readFile(join(root, 'private', mapEntry.path)) : null
    return { receipt, scriptBytes, mapBytes }
  }
}

export async function writeBytes(path, data) {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, data)
}

export async function directoryFileReader(root) {
  const base = resolve(root)
  return async (path) => {
    try {
      return await readFile(join(base, path))
    } catch {
      return null
    }
  }
}
