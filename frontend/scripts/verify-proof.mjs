// 离线核验证明包：只依赖证明包自身，不需要原交付目录。
// 用法：npm run verify-proof -- <证明包目录>
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { verifyProofPackage } from '../src/diagnostic/core.ts'
import { directoryFileReader } from './diagnostic-fs.mjs'

const [packageDirectory] = process.argv.slice(2)
if (!packageDirectory) {
  throw new Error('用法：npm run verify-proof -- <证明包目录>')
}
const root = resolve(packageDirectory)
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const reader = await directoryFileReader(root)
const result = await verifyProofPackage(pkg, reader)

const lines = [
  `证明包 ${result.packageId}（报错单 ${result.ticketId}）`,
  `清单摘要：${result.digestOk ? '一致' : '被破坏'}`,
]
for (const item of result.items) {
  const { file, line, column } = item.location
  lines.push(
    `[${item.status}] 件号 ${item.refId} 印次 ${item.edition} 位置 ${file}:${line}:${column} — ${item.detail}`,
  )
}
lines.push(`合计：匹配 ${result.matched}，缺映射 ${result.missing}，不匹配 ${result.mismatched}`)
console.log(lines.join('\n'))
console.log(JSON.stringify(result))

if (!result.digestOk || result.mismatched > 0) {
  process.exitCode = 1
}
