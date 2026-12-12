// 离线试修签条：离线维修班出具签条、任意电脑核验指纹、维修窗口在原报错单核收与回查。
// 用法：
//   npm run repair-slip -- issue  <报错单.json> <件号> <班组> <试修结果> [输出目录]
//   npm run repair-slip -- verify <签条.json>
//   npm run repair-slip -- accept <报错单.json> <窗口台账.json> <签条.json>
//   npm run repair-slip -- list   <报错单.json> <窗口台账.json>
import { access, readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { acceptSlip, createRepairSlip, verifySlipFingerprint } from '../src/diagnostic/core.ts'

const [subcommand, ...args] = process.argv.slice(2)

async function readJson(path) {
  return JSON.parse(await readFile(resolve(path), 'utf8'))
}

async function writeJsonExclusive(path, value) {
  try {
    await access(path)
    throw new Error(`文件已存在，拒绝覆盖：${path}`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
}

if (subcommand === 'issue') {
  const [ticketPath, refId, crew, resultText, outputArg = 'repair-slips'] = args
  if (!ticketPath || !refId || !crew || !resultText) {
    throw new Error('用法：repair-slip issue <报错单.json> <件号> <班组> <试修结果> [输出目录]')
  }
  const ticket = await readJson(ticketPath)
  const item = ticket.items.find((entry) => entry.refId === refId)
  if (!item) throw new Error(`报错单 ${ticket.ticketId} 中没有件号 ${refId}`)
  const slip = await createRepairSlip({
    ticketId: ticket.ticketId,
    refId: item.refId,
    edition: item.edition,
    location: item.location,
    result: resultText,
    crew,
  })
  const output = join(resolve(outputArg), `${slip.slipId}.json`)
  await writeJsonExclusive(output, slip)
  console.log(JSON.stringify({ slipId: slip.slipId, crew: slip.crew, file: output, fingerprint: slip.fingerprint }))
} else if (subcommand === 'verify') {
  const [slipPath] = args
  if (!slipPath) throw new Error('用法：repair-slip verify <签条.json>')
  const slip = await readJson(slipPath)
  const ok = await verifySlipFingerprint(slip)
  console.log(
    JSON.stringify({
      slipId: slip.slipId,
      ticketId: slip.ticketId,
      refId: slip.refId,
      edition: slip.edition,
      crew: slip.crew,
      fingerprintOk: ok,
    }),
  )
  if (!ok) process.exitCode = 1
} else if (subcommand === 'accept') {
  const [ticketPath, ledgerPath, slipPath] = args
  if (!ticketPath || !ledgerPath || !slipPath) {
    throw new Error('用法：repair-slip accept <报错单.json> <窗口台账.json> <签条.json>')
  }
  const ticket = await readJson(ticketPath)
  const slip = await readJson(slipPath)
  let ledger
  try {
    ledger = await readJson(ledgerPath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    ledger = { crews: ['甲维修班', '乙接班班'], receipts: [] }
  }
  const outcome = await acceptSlip(ledger, ticket, slip)
  if (outcome.ok) {
    // 核收成功后写回台账；签条去重与入账规则已由 acceptSlip 保证。
    await mkdir(dirname(resolve(ledgerPath)), { recursive: true })
    await writeFile(resolve(ledgerPath), JSON.stringify(ledger, null, 2) + '\n')
  }
  console.log(
    JSON.stringify({
      ok: outcome.ok,
      duplicated: outcome.duplicated,
      message: outcome.message,
      receiptCount: ledger.receipts.length,
      receipt: outcome.receipt,
    }),
  )
  if (!outcome.ok) process.exitCode = 1
} else if (subcommand === 'list') {
  const [ticketPath, ledgerPath] = args
  if (!ticketPath || !ledgerPath) {
    throw new Error('用法：repair-slip list <报错单.json> <窗口台账.json>')
  }
  const ticket = await readJson(ticketPath)
  let ledger
  try {
    ledger = await readJson(ledgerPath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    ledger = { crews: ['甲维修班', '乙接班班'], receipts: [] }
  }
  const receipts = ledger.receipts.filter((receipt) => receipt.ticketId === ticket.ticketId)
  console.log(
    JSON.stringify({
      ticketId: ticket.ticketId,
      receiptCount: receipts.length,
      receipts,
    }, null, 2),
  )
} else {
  throw new Error('未知子命令，可用：issue / verify / accept / list')
}
