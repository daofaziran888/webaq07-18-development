import { readFile, writeFile } from 'node:fs/promises'
import {
  buildProofPackage,
  verifyProofPackage,
  acceptSlip,
  createRepairSlip,
  createDispatch,
  createCaseOrder,
  receiveCaseOrder,
  prefillReview,
  expandReviewScope,
  submitReview,
  signOff,
  verifiedScope,
} from '/workspace/frontend/src/diagnostic/core.ts'

const read = (p) => readFile(p, 'utf8').then(JSON.parse)
const ticket = await read('ticket.json')
const pkg = await read(`${process.argv[2]}/package.json`)
const ledger = await read('ledger/window-ledger.json')

// 用补齐后的证明包做离线核验（文件直接从包内读）。
const reader = async (path) => {
  try {
    return await readFile(`${process.argv[2]}/${path}`)
  } catch {
    return null
  }
}
const verification = await verifyProofPackage(pkg, reader)
console.log('补齐后核验:', JSON.stringify({ matched: verification.matched, missing: verification.missing, mismatched: verification.mismatched }))

// 整案工单：先待接收。
const order = createCaseOrder(ticket)
console.log('整案工单初始状态:', order.status)
const received = receiveCaseOrder(order)
console.log('接收后状态:', received.status)

async function run(mode) {
  console.log(`\n========== 受领办法：${mode} ==========`)
  const dispatch = createDispatch({
    ticket,
    pkg,
    verification,
    mode,
    originalCrew: '甲维修班',
    successorCrew: '乙接班班',
    ledger,
  })
  console.log('派工内容:')
  for (const w of dispatch.items) {
    console.log(`  ${w.refId}/${w.edition} 作业=${w.kind} 负责=${w.ownerCrew} 签条=${w.slipId ?? '无'} 证据=${w.evidence.sourceTarget.source}:${w.evidence.sourceTarget.line}:${w.evidence.sourceTarget.column}`)
  }
  const jia = 'PART-007', yi = 'PART-008'
  // 开工前两班都填好复核结果（尚未签收）。
  prefillReview(dispatch, jia, '甲维修班', '甲原范围预填结果')
  prefillReview(dispatch, jia, '乙接班班', '乙原范围预填结果')
  // 维修窗口开工前确认甲应多核一段；原范围试修记录仍有效、班组不变。
  const extra = expandReviewScope(dispatch, jia, '增补绝缘段复核')
  const ownerBefore = dispatch.items.find((w) => w.refId === jia).ownerCrew
  // 两班依次凭先前结果提交，验证写入权限。
  const crews = ['甲维修班', '乙接班班']
  for (const crew of crews) {
    try {
      submitReview(dispatch, jia, 'SEG-ORIGINAL', crew, `${crew}提交原范围复核`)
      console.log(`  原范围提交成功：${crew}`)
    } catch (e) {
      console.log(`  原范围提交被拒（${crew}）：${e.message}`)
    }
  }
  console.log('  扩范围后负责班组是否不变:', dispatch.items.find((w) => w.refId === jia).ownerCrew === ownerBefore)
  // 未核齐不能签收。
  try {
    signOff(dispatch, jia, ownerBefore)
    console.log('  错误：未核齐竟能签收')
  } catch (e) {
    console.log('  未核齐签收被拦:', e.message)
  }
  // 负责班组补齐增补段后两段核齐才结甲。
  submitReview(dispatch, jia, extra.segmentId, ownerBefore, `${ownerBefore}提交增补段复核`)
  console.log('  甲已核范围:', verifiedScope(dispatch, jia).join('、'))
  signOff(dispatch, jia, ownerBefore)
  console.log(`  甲结案：${dispatch.items.find((w) => w.refId === jia).closed}，结案凭据签条=${dispatch.items.find((w) => w.refId === jia).slipId}`)
  // 乙的实际派工与签收。
  const yiWork = dispatch.items.find((w) => w.refId === yi)
  submitReview(dispatch, yi, 'SEG-ORIGINAL', yiWork.ownerCrew, `${yiWork.ownerCrew}乙维修复核`)
  signOff(dispatch, yi, yiWork.ownerCrew)
  console.log(`  乙结案：${yiWork.closed}，作业类型=${yiWork.kind}，负责=${yiWork.ownerCrew}`)
  // 另一班不能写甲。
  const other = ownerBefore === '甲维修班' ? '乙接班班' : '甲维修班'
  try {
    submitReview(dispatch, jia, 'SEG-ORIGINAL', other, '越权写甲')
    console.log('  错误：非负责班组竟能写甲')
  } catch (e) {
    console.log(`  非负责班组（${other}）写甲被拦：${e.message}`)
  }
  return dispatch
}

const d1 = await run('承接原班责任')
const d2 = await run('整案受领')
await writeFile('e2e-dispatch-result.json', JSON.stringify({ d1, d2 }, null, 2))
console.log('\n两种办法均完成，结果已写入 e2e-dispatch-result.json')
