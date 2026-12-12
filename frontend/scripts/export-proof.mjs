// 按报错单导出内部诊断证明包：只读取已签发印次的回执与私有映射，输出独立可离线核验的证明包。
// 用法：npm run export-proof -- <报错单.json> [交付根目录] [证明包输出根目录]
import { mkdir, writeFile, access, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { buildProofPackage, createTicket } from '../src/diagnostic/core.ts'
import { releaseProvider, writeBytes } from './diagnostic-fs.mjs'

const [ticketPath, releaseArg = 'proof-releases', outputArg = 'diagnostic-packages'] = process.argv.slice(2)
if (!ticketPath) {
  throw new Error('用法：npm run export-proof -- <报错单.json> [交付根目录] [证明包输出根目录]')
}
const releaseRoot = resolve(releaseArg)
const outputRoot = resolve(outputArg)
// 证明包禁止落在印次交付根之内，也禁止落在它的兄弟位置（同属一个交付根会被一并公开领取）。
// 只有相对交付根先向上跳出（'..' 开头）才视为目录外的私有位置。
const escape = relative(releaseRoot, outputRoot)
if (escape === '' || !escape.startsWith('..')) {
  throw new Error('证明包输出目录必须在印次交付根目录之外（含其兄弟目录），公开交付不得包含任何私有证明材料')
}

const definition = JSON.parse(await readFile(resolve(ticketPath), 'utf8'))
const ticket = createTicket(
  definition.school,
  definition.ticketId,
  definition.items.map((item) => ({
    refId: item.refId,
    edition: item.edition,
    location: item.location,
    note: item.note,
  })),
)

const provider = await releaseProvider(releaseRoot)
const pkg = await buildProofPackage(ticket, provider)

const destination = join(outputRoot, pkg.packageId)
try {
  await access(destination)
  throw new Error(`证明包 ${pkg.packageId} 已存在，重复取包不得覆盖已签收结果对应的原印次材料`)
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
await mkdir(destination, { recursive: true })

// 重新从签发目录取一遍材料写入证明包，哈希仍以核心封存清单为准。
for (const item of pkg.items) {
  const material = await provider(item.edition, item)
  await writeBytes(join(destination, item.script.path), material.scriptBytes)
  if (item.map && material.mapBytes) {
    await writeBytes(join(destination, item.map.path), material.mapBytes)
  }
}

await writeFile(
  join(destination, 'package.json'),
  JSON.stringify(pkg, null, 2) + '\n',
  { flag: 'wx' },
)

const index = {
  packageId: pkg.packageId,
  ticketId: pkg.ticketId,
  school: pkg.school,
  located: pkg.items.filter((item) => item.status === '已定位').length,
  missing: pkg.items.filter((item) => item.status === '缺映射').length,
  digest: pkg.digest,
  directory: destination,
}
await writeFile(
  join(destination, 'README.txt'),
  [
    `内部诊断证明包 ${pkg.packageId}`,
    `报错单：${pkg.ticketId}（${pkg.school}）`,
    `封存时间：${pkg.createdAt}`,
    `材料状态：已定位 ${index.located} 项，缺映射 ${index.missing} 项（缺映射项不得标记为已定位）`,
    '离线核验：npm run verify-proof -- ' + destination,
    '本包为内部材料，禁止放入任何公开交付目录。',
    '',
  ].join('\n'),
  { flag: 'wx' },
)
console.log(JSON.stringify(index))
