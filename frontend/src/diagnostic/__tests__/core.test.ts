import { describe, it, expect, beforeEach } from 'vitest'
import {
  acceptSlip,
  buildProofPackage,
  createCaseOrder,
  createDispatch,
  createRepairSlip,
  createTicket,
  digestOf,
  expandReviewScope,
  findOriginal,
  itemKey,
  prefillReview,
  receiveCaseOrder,
  sha256Hex,
  signOff,
  submitReview,
  verifiedScope,
  verifyProofPackage,
  verifySlipFingerprint,
  type FaultTicket,
  type FileHash,
  type ProofPackage,
  type ReleaseMaterial,
  type ReleaseProvider,
  type TicketItem,
  type WindowLedger,
} from '@/diagnostic/core'

// ---- 合成数据：两个印次，同一报错单的甲（有映射）乙（首次缺映射）两处 ----

const SCRIPT_A = new TextEncoder().encode('// edition A built script\nconst a = 1\n')
const SCRIPT_B = new TextEncoder().encode('// edition B built script\nconst b = 2\n')

// 生成一个最小可用的 sourcemap：生成位置 (1, 10) 回溯到 src/main.ts (2, 4)。
function buildMap(edition: string, sourceFile: string) {
  return {
    version: 3,
    file: 'assets/app.js',
    sources: [sourceFile],
    sourcesContent: [`// source of ${edition}`],
    names: [],
    mappings: ';', // 第 1 行空，第 2 行见下方替换
  }
}

// 直接构造 VLQ：genCol=10 -> [10,0]；src=0, srcLine=1(0-based), srcCol=3
function encodeVLQ(value: number): string {
  const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let n = Math.abs(value) << 1
  if (value < 0) n |= 1
  let out = ''
  do {
    let digit = n & 31
    n >>= 5
    if (n > 0) digit |= 32
    out += BASE64[digit]
  } while (n > 0)
  return out
}

function encodeSegment(fields: number[]): string {
  return fields.map(encodeVLQ).join('')
}

function makeMapBytes(sourceFile: string): Uint8Array {
  const segment = encodeSegment([10, 0, 1, 3])
  const map = {
    version: 3,
    file: 'assets/app.js',
    sources: [sourceFile],
    sourcesContent: [''],
    names: [],
    mappings: `;${segment}`,
  }
  return new TextEncoder().encode(JSON.stringify(map))
}

async function receiptFixture(edition: string, script: Uint8Array, map: Uint8Array | null) {
  const scriptHash = await sha256Hex(script)
  const deployed: FileHash[] = [{ path: 'assets/app.js', bytes: script.length, sha256: scriptHash }]
  const maps: FileHash[] = []
  if (map) maps.push({ path: 'assets/app.js.map', bytes: map.length, sha256: await sha256Hex(map) })
  return { receipt: { edition, deployed, maps }, scriptHash }
}

const LOCATION = { file: 'assets/app.js', line: 2, column: 11 }

function ticketItems(): TicketItem[] {
  return [
    { refId: 'JIAN-1', edition: 'ED-A', location: { ...LOCATION }, note: '甲处' },
    { refId: 'JIAN-2', edition: 'ED-B', location: { ...LOCATION }, note: '乙处' },
  ]
}

function makeTicket(): FaultTicket {
  return createTicket('合成学校', 'ERR-2026-001', ticketItems())
}

function memoryProvider(materials: Record<string, ReleaseMaterial>): ReleaseProvider {
  return async (edition) => {
    const material = materials[edition]
    if (!material) throw new Error(`缺少印次 ${edition} 的签发材料`)
    return material
  }
}

async function buildMaterials(includeMapB: boolean) {
  const mapA = makeMapBytes('src/main.ts')
  const mapB = makeMapBytes('src/views/other.ts')
  const fixtureA = await receiptFixture('ED-A', SCRIPT_A, mapA)
  const fixtureB = await receiptFixture('ED-B', SCRIPT_B, includeMapB ? mapB : null)
  return {
    mapA,
    mapB: includeMapB ? mapB : null,
    materials: {
      'ED-A': { receipt: fixtureA.receipt, scriptBytes: SCRIPT_A, mapBytes: mapA },
      'ED-B': {
        receipt: fixtureB.receipt,
        scriptBytes: SCRIPT_B,
        mapBytes: includeMapB ? mapB : null,
      },
    } as Record<string, ReleaseMaterial>,
  }
}

function packageReader(pkg: ProofPackage, files: Record<string, Uint8Array>) {
  return async (path: string) => files[path] ?? null
}

async function packageFiles(pkg: ProofPackage, materials: Record<string, ReleaseMaterial>) {
  const files: Record<string, Uint8Array> = {}
  for (const item of pkg.items) {
    const material = materials[item.edition]
    files[item.script.path] = material.scriptBytes
    if (item.map && material.mapBytes) files[item.map.path] = material.mapBytes
  }
  return files
}

// ==================== 基础工具 ====================

describe('诊断基础工具', () => {
  it('sha256 与已知向量一致', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('规范序列化对键顺序不敏感', async () => {
    const a = await digestOf({ x: 1, y: { p: 2, q: 3 } })
    const b = await digestOf({ y: { q: 3, p: 2 }, x: 1 })
    expect(a).toBe(b)
  })

  it('findOriginal 用自带 VLQ 解析回溯源位置', () => {
    const map = JSON.parse(new TextDecoder().decode(makeMapBytes('src/main.ts')))
    expect(findOriginal(map, 1, 10)).toEqual({ source: 'src/main.ts', line: 2, column: 4 })
    expect(findOriginal({ sources: ['x.ts'], mappings: ';;' }, 5, 0)).toBeNull()
  })

  it('findOriginal 在行首映射未出现时回退到上一行最近映射（与 node:module SourceMap 一致）', () => {
    // 第 1 行 genCol0 有映射；第 2 行首个映射在 genCol3。
    const line1 = encodeSegment([0, 0, 0, 0])
    const line2 = encodeSegment([3, 0, 0, 1])
    const map = { sources: ['src/main.ts'], mappings: `${line1};${line2}` }
    // 第 2 行列 0~2 回退到第 1 行的映射（1-based 行 1 列 1）。
    for (const col of [0, 1, 2]) {
      expect(findOriginal(map, 1, col)).toEqual({ source: 'src/main.ts', line: 1, column: 1 })
    }
    // 到达 genCol3 后采用本行映射（源列 +1 → 1-based 列 2）。
    expect(findOriginal(map, 1, 3)).toEqual({ source: 'src/main.ts', line: 1, column: 2 })
  })
})

// ==================== 报错单 ====================

describe('报错单', () => {
  it('同一报错单允许两个印次不同位置，键为件号+印次', () => {
    const ticket = makeTicket()
    expect(ticket.items).toHaveLength(2)
    expect(itemKey('JIAN-1', 'ED-A')).toBe('JIAN-1@ED-A')
  })

  it('件号+印次重复时报错', () => {
    const items = ticketItems()
    items[1] = { ...items[0] }
    expect(() => createTicket('合成学校', 'ERR-X', items)).toThrow()
  })

  it('非法脚本路径或行列号报错', () => {
    expect(() =>
      createTicket('校', 'E', [{ refId: 'r', edition: 'e', location: { file: '../secret.js', line: 1, column: 1 } }]),
    ).toThrow()
    expect(() =>
      createTicket('校', 'E', [{ refId: 'r', edition: 'e', location: { file: 'assets/a.js', line: 0, column: 1 } }]),
    ).toThrow()
  })
})

// ==================== 证明包封存与离线核验 ====================

describe('证明包：补齐前后取包', () => {
  it('乙缺映射时：甲已定位、乙保留为缺映射且不被标成已定位', async () => {
    const { materials } = await buildMaterials(false)
    const pkg = await buildProofPackage(makeTicket(), memoryProvider(materials))
    const byEdition = new Map(pkg.items.map((item) => [item.edition, item]))
    expect(byEdition.get('ED-A')?.status).toBe('已定位')
    expect(byEdition.get('ED-B')?.status).toBe('缺映射')
    expect(byEdition.get('ED-B')?.map).toBeNull()
    expect(byEdition.get('ED-B')?.sourceTarget).toBeNull()
    expect(byEdition.get('ED-B')?.reason).toContain('映射')
  })

  it('离线核验只靠证明包本身：甲匹配、乙缺映射', async () => {
    const { materials } = await buildMaterials(false)
    const pkg = await buildProofPackage(makeTicket(), memoryProvider(materials))
    const files = await packageFiles(pkg, materials)
    const result = await verifyProofPackage(pkg, packageReader(pkg, files))
    expect(result.digestOk).toBe(true)
    expect(result.matched).toBe(1)
    expect(result.missing).toBe(1)
    expect(result.mismatched).toBe(0)
    const a = result.items.find((i) => i.edition === 'ED-A')
    const b = result.items.find((i) => i.edition === 'ED-B')
    expect(a?.status).toBe('匹配')
    expect(a?.sourcemapOk).toBe(true)
    expect(b?.status).toBe('缺映射')
  })

  it('映射补齐后再次取包：两处全部已定位，且不覆盖旧包与原印次', async () => {
    const before = await buildMaterials(false)
    const pkgBefore = await buildProofPackage(makeTicket(), memoryProvider(before.materials))
    const after = await buildMaterials(true)
    const ticket2 = makeTicket()
    const pkgAfter = await buildProofPackage(ticket2, memoryProvider(after.materials), new Date(Date.now() + 1000))
    expect(pkgBefore.packageId).not.toBe(pkgAfter.packageId)
    expect(pkgAfter.items.every((item) => item.status === '已定位')).toBe(true)
    // 旧包内容保持原样，乙仍是缺映射。
    expect(pkgBefore.items.find((i) => i.edition === 'ED-B')?.status).toBe('缺映射')
    const files = await packageFiles(pkgAfter, after.materials)
    const result = await verifyProofPackage(pkgAfter, packageReader(pkgAfter, files))
    expect(result.matched).toBe(2)
    expect(result.missing).toBe(0)
  })

  it('把甲的映射误换成乙的同名附件：甲显示不匹配，乙仍可独立核证', async () => {
    const { materials, mapA, mapB } = await buildMaterials(true)
    const pkg = await buildProofPackage(makeTicket(), memoryProvider(materials))
    const files = await packageFiles(pkg, materials)
    const itemA = pkg.items.find((i) => i.edition === 'ED-A') as NonNullable<ProofPackage['items'][number]>
    // 用乙的映射字节覆盖甲证明包里的同名附件（文件名相同、内容不同）。
    files[itemA.map!.path] = mapB as Uint8Array
    expect(mapB && await sha256Hex(mapB)).not.toBe(itemA.map!.sha256)
    expect(await sha256Hex(mapA)).toBe(itemA.map!.sha256)
    const result = await verifyProofPackage(pkg, packageReader(pkg, files))
    const a = result.items.find((i) => i.edition === 'ED-A')
    const b = result.items.find((i) => i.edition === 'ED-B')
    expect(a?.status).toBe('不匹配')
    expect(a?.mapHashOk).toBe(false)
    expect(b?.status).toBe('匹配')
    expect(result.mismatched).toBe(1)
    expect(result.matched).toBe(1)
  })

  it('清单摘要被改动后核验失败', async () => {
    const { materials } = await buildMaterials(false)
    const pkg = await buildProofPackage(makeTicket(), memoryProvider(materials))
    const tampered: ProofPackage = {
      ...pkg,
      items: pkg.items.map((item) =>
        item.edition === 'ED-B' ? { ...item, status: '已定位' } : item,
      ) as ProofPackage['items'],
    }
    const files = await packageFiles(pkg, materials)
    const result = await verifyProofPackage(tampered, packageReader(tampered, files))
    expect(result.digestOk).toBe(false)
    expect(result.items.every((item) => item.status === '不匹配')).toBe(true)
  })

  it('缺映射项即使后来被塞入映射文件，仍不得标记为已定位', async () => {
    const { materials, mapB } = await buildMaterials(false)
    const pkg = await buildProofPackage(makeTicket(), memoryProvider(materials))
    const files = await packageFiles(pkg, materials)
    const itemB = pkg.items.find((i) => i.edition === 'ED-B')!
    files[`files/ED-B/assets/app.js.map`] = mapB as Uint8Array
    const result = await verifyProofPackage(pkg, packageReader(pkg, files))
    expect(result.items.find((i) => i.edition === 'ED-B')?.status).toBe('缺映射')
    expect(itemB.status).toBe('缺映射')
  })

  it('脚本与签发回执哈希不符时封存直接失败', async () => {
    const { materials } = await buildMaterials(true)
    const broken: Record<string, ReleaseMaterial> = {
      ...materials,
      'ED-A': { ...materials['ED-A'], scriptBytes: new TextEncoder().encode('tampered') },
    }
    await expect(buildProofPackage(makeTicket(), memoryProvider(broken))).rejects.toThrow('回执不符')
  })
})

// ==================== 离线签条与窗口核收 ====================

describe('离线试修签条', () => {
  let ledger: WindowLedger
  let ticket: FaultTicket

  beforeEach(() => {
    ledger = { crews: ['甲维修班', '乙接班班'], receipts: [] }
    ticket = makeTicket()
  })

  async function slipFor(refId: string, edition: string, crew = '甲维修班') {
    const item = ticket.items.find((i) => i.refId === refId && i.edition === edition)!
    return createRepairSlip({
      ticketId: ticket.ticketId,
      refId: item.refId,
      edition: item.edition,
      location: item.location,
      result: '甲处离线试修完成，绝缘更换',
      crew,
    })
  }

  it('签条只对甲处负责，载有报错单号、原印次、位置、结果与班组', async () => {
    const slip = await slipFor('JIAN-1', 'ED-A')
    expect(slip.ticketId).toBe('ERR-2026-001')
    expect(slip.edition).toBe('ED-A')
    expect(slip.crew).toBe('甲维修班')
    expect(await verifySlipFingerprint(slip)).toBe(true)
  })

  it('篡改签条后指纹核验失败', async () => {
    const slip = await slipFor('JIAN-1', 'ED-A')
    expect(await verifySlipFingerprint({ ...slip, result: '被改写' })).toBe(false)
  })

  it('同件号但来自另一印次的签条不能核收', async () => {
    // 构造印次为 ED-B 但件号仍是 JIAN-1 的签条（件号相同、印次不同）。
    const item = ticket.items.find((i) => i.refId === 'JIAN-1')!
    const wrong = await createRepairSlip({
      ticketId: ticket.ticketId,
      refId: 'JIAN-1',
      edition: 'ED-B',
      location: item.location,
      result: '错印次签条',
      crew: '甲维修班',
    })
    const outcome = await acceptSlip(ledger, ticket, wrong)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('印次不符')
    expect(ledger.receipts).toHaveLength(0)
  })

  it('出具班组不在名录时不能核收', async () => {
    const slip = await slipFor('JIAN-1', 'ED-A', '外来班组')
    const outcome = await acceptSlip(ledger, ticket, slip)
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('班组')
  })

  it('正确签条核收一次入账，重复交回仍是同一条收件', async () => {
    const slip = await slipFor('JIAN-1', 'ED-A')
    const first = await acceptSlip(ledger, ticket, slip)
    expect(first.ok).toBe(true)
    expect(first.duplicated).toBe(false)
    expect(ledger.receipts).toHaveLength(1)
    const second = await acceptSlip(ledger, ticket, slip)
    expect(second.ok).toBe(true)
    expect(second.duplicated).toBe(true)
    expect(second.receipt?.slipId).toBe(first.receipt?.slipId)
    expect(ledger.receipts).toHaveLength(1)
  })

  it('核收本身不派工：台账只有收件，没有派工对象', async () => {
    const slip = await slipFor('JIAN-1', 'ED-A')
    await acceptSlip(ledger, ticket, slip)
    expect(ledger.receipts[0]).not.toHaveProperty('dispatchId')
  })

  it('非本报错单的签条不能核收', async () => {
    const item = ticket.items[0]
    const foreign = await createRepairSlip({
      ticketId: 'ERR-OTHER',
      refId: item.refId,
      edition: item.edition,
      location: item.location,
      result: '别的单',
      crew: '甲维修班',
    })
    const outcome = await acceptSlip(ledger, ticket, foreign)
    expect(outcome.ok).toBe(false)
  })
})

// ==================== 整案工单 ====================

describe('整案工单', () => {
  it('工单初始待接收，接收后可回查，重复接收保持同一条', () => {
    const order = createCaseOrder(makeTicket())
    expect(order.status).toBe('待接收')
    const received = receiveCaseOrder(order)
    expect(received.status).toBe('已接收')
    expect(receiveCaseOrder(received).receivedAt).toBe(received.receivedAt)
  })
})

// ==================== 派工与复核 ====================

async function dispatchFixture(mode: '承接原班责任' | '整案受领') {
  const { materials } = await buildMaterials(true)
  const ticket = makeTicket()
  const pkg = await buildProofPackage(ticket, memoryProvider(materials))
  const files = await packageFiles(pkg, materials)
  const verification = await verifyProofPackage(pkg, packageReader(pkg, files))
  const ledger: WindowLedger = { crews: ['甲维修班', '乙接班班'], receipts: [] }
  // 甲处已有离线核收签条。
  const itemA = ticket.items[0]
  const slip = await createRepairSlip({
    ticketId: ticket.ticketId,
    refId: itemA.refId,
    edition: itemA.edition,
    location: itemA.location,
    result: '甲处离线试修完成',
    crew: '甲维修班',
  })
  await acceptSlip(ledger, ticket, slip)
  const dispatch = createDispatch({
    ticket,
    pkg,
    verification,
    mode,
    originalCrew: '甲维修班',
    successorCrew: '乙接班班',
    ledger,
  })
  return { ticket, pkg, verification, ledger, dispatch }
}

describe('派工：两种受领办法', () => {
  it('承接原班责任：签条是甲的既有接收凭据，甲复核归原班，本次只给接班派乙', async () => {
    const { dispatch } = await dispatchFixture('承接原班责任')
    const a = dispatch.items.find((i) => i.refId === 'JIAN-1')!
    const b = dispatch.items.find((i) => i.refId === 'JIAN-2')!
    expect(a.kind).toBe('试修复核')
    expect(a.ownerCrew).toBe('甲维修班')
    expect(a.slipId).toMatch(/^SLIP-/)
    expect(b.kind).toBe('维修')
    expect(b.ownerCrew).toBe('乙接班班')
    expect(b.slipId).toBeNull()
  })

  it('整案受领：甲乙都交接班班组，甲做现场复核并由其签字，乙下发维修', async () => {
    const { dispatch } = await dispatchFixture('整案受领')
    const a = dispatch.items.find((i) => i.refId === 'JIAN-1')!
    const b = dispatch.items.find((i) => i.refId === 'JIAN-2')!
    expect(a.ownerCrew).toBe('乙接班班')
    expect(a.kind).toBe('试修复核')
    expect(a.slipId).toMatch(/^SLIP-/)
    expect(b.ownerCrew).toBe('乙接班班')
    expect(b.kind).toBe('维修')
  })

  it('证据未全部核实时禁止派工（乙映射补齐前不能派）', async () => {
    const { materials } = await buildMaterials(false)
    const ticket = makeTicket()
    const pkg = await buildProofPackage(ticket, memoryProvider(materials))
    const files = await packageFiles(pkg, materials)
    const verification = await verifyProofPackage(pkg, packageReader(pkg, files))
    const ledger: WindowLedger = { crews: ['甲维修班', '乙接班班'], receipts: [] }
    expect(() =>
      createDispatch({
        ticket,
        pkg,
        verification,
        mode: '整案受领',
        originalCrew: '甲维修班',
        successorCrew: '乙接班班',
        ledger,
      }),
    ).toThrow(/已核实/)
  })

  it('不能凭甲处签条就把乙算成已接办', async () => {
    const { dispatch } = await dispatchFixture('整案受领')
    const b = dispatch.items.find((i) => i.refId === 'JIAN-2')!
    expect(b.slipId).toBeNull()
    expect(b.kind).toBe('维修')
  })

  it('每个工班都拿到可执行范围与原印次证据', async () => {
    const { dispatch } = await dispatchFixture('承接原班责任')
    for (const item of dispatch.items) {
      expect(item.segments).toHaveLength(1)
      expect(item.evidence.sourceTarget.source).toMatch(/^src\//)
      expect(item.evidence.sourceTarget.line).toBe(2)
      expect(item.evidence.packageId).toMatch(/^PKG-/)
    }
  })
})

describe('复核范围增补与签收权限', () => {
  it('承接原班责任：两班先填结果；扩范围后原班签收原范围，增补段补核后两段核齐才结甲', async () => {
    const { dispatch } = await dispatchFixture('承接原班责任')
    const ref = 'JIAN-1'
    // 开工前两班都填好了复核结果，还没签收。
    prefillReview(dispatch, ref, '甲维修班', '甲预填-原范围')
    prefillReview(dispatch, ref, '乙接班班', '乙预填-原范围')
    expect(verifiedScope(dispatch, ref)).toEqual([])
    // 维修窗口确认甲应多核一段，原范围试修记录仍有效、派工班组不变。
    const extra = expandReviewScope(dispatch, ref, '增补绝缘段复核')
    expect(dispatch.items.find((i) => i.refId === ref)!.ownerCrew).toBe('甲维修班')
    // 两班凭先前填好的结果回原单签收：只有负责班组（原班）能写。
    expect(() => submitReview(dispatch, ref, 'SEG-ORIGINAL', '乙接班班', '乙试图写入')).toThrow(/查看权限/)
    submitReview(dispatch, ref, 'SEG-ORIGINAL', '甲维修班', '甲预填-原范围')
    // 增补段未核齐前不能结案。
    expect(() => signOff(dispatch, ref, '甲维修班')).toThrow(/未核齐/)
    expect(verifiedScope(dispatch, ref)).toEqual(['SEG-ORIGINAL'])
    submitReview(dispatch, ref, extra.segmentId, '甲维修班', '增补段复核通过')
    expect(verifiedScope(dispatch, ref).sort()).toEqual(['SEG-EXTRA-1', 'SEG-ORIGINAL'])
    signOff(dispatch, ref, '甲维修班')
    expect(dispatch.items.find((i) => i.refId === ref)!.closed).toBe(true)
    // 预填记录仍可回查。
    const prefills = dispatch.items.find((i) => i.refId === ref)!.segments[0].prefills
    expect(prefills.map((p) => p.crew)).toEqual(['甲维修班', '乙接班班'])
  })

  it('整案受领：接班班组按补齐后的完整范围复核并签收，原填结果供回查，另一班不能写', async () => {
    const { dispatch } = await dispatchFixture('整案受领')
    const ref = 'JIAN-1'
    prefillReview(dispatch, ref, '甲维修班', '原班先填结果')
    expandReviewScope(dispatch, ref, '增补绝缘段复核')
    expect(() => submitReview(dispatch, ref, 'SEG-ORIGINAL', '甲维修班', '原班试图写入')).toThrow(/查看权限/)
    submitReview(dispatch, ref, 'SEG-ORIGINAL', '乙接班班', '接班按完整范围复核-原范围')
    submitReview(dispatch, ref, 'SEG-EXTRA-1', '乙接班班', '接班复核-增补段')
    signOff(dispatch, ref, '乙接班班')
    expect(dispatch.items.find((i) => i.refId === ref)!.closed).toBe(true)
    expect(dispatch.items.find((i) => i.refId === ref)!.segments[0].prefills).toHaveLength(1)
  })

  it('乙处维修由对应负责班组签收，未核齐不能结', async () => {
    const { dispatch } = await dispatchFixture('承接原班责任')
    const ref = 'JIAN-2'
    expect(() => signOff(dispatch, ref, '乙接班班')).toThrow(/未核齐/)
    submitReview(dispatch, ref, 'SEG-ORIGINAL', '乙接班班', '乙维修复核通过')
    signOff(dispatch, ref, '乙接班班')
    expect(dispatch.items.find((i) => i.refId === ref)!.closed).toBe(true)
  })

  it('非负责班组可查看接办归属但不能写入甲的交接结果', async () => {
    const { dispatch } = await dispatchFixture('整案受领')
    const ref = 'JIAN-1'
    // 查看不抛错。
    expect(dispatch.items.find((i) => i.refId === ref)!.ownerCrew).toBe('乙接班班')
    expect(() => submitReview(dispatch, ref, 'SEG-ORIGINAL', '甲维修班', '越权')).toThrow()
    expect(() => signOff(dispatch, ref, '甲维修班')).toThrow()
  })
})
