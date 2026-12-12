// 报错单诊断领域核心：不依赖文件系统与 DOM，浏览器维修窗口与 Node 离线脚本共用。
// 所有完整性判断都基于 sha256 与规范序列化，离线电脑只需证明包本身即可逐项核验。

export interface FaultLocation {
  file: string
  line: number
  column: number
}

export interface TicketItem {
  refId: string
  edition: string
  location: FaultLocation
  note?: string
}

export interface FaultTicket {
  ticketId: string
  school: string
  createdAt: string
  items: TicketItem[]
}

export interface FileHash {
  path: string
  bytes: number
  sha256: string
}

export interface ReleaseReceipt {
  edition: string
  deployed: FileHash[]
  maps: FileHash[]
}

export type ItemProofStatus = '已定位' | '缺映射'

export interface BundledFile {
  path: string
  sha256: string
}

export interface SourceTarget {
  source: string
  line: number
  column: number
}

export interface PackageItem {
  itemId: string
  ticketId: string
  refId: string
  edition: string
  location: FaultLocation
  status: ItemProofStatus
  reason: string | null
  script: BundledFile
  map: BundledFile | null
  sourceTarget: SourceTarget | null
  receiptScriptSha256: string
  receiptMapSha256: string | null
}

export interface ProofPackage {
  packageId: string
  ticketId: string
  school: string
  createdAt: string
  items: PackageItem[]
  digest: string
}

export type VerifyStatus = '匹配' | '不匹配' | '缺映射'

export interface ItemVerifyResult {
  itemId: string
  refId: string
  edition: string
  location: FaultLocation
  status: VerifyStatus
  scriptHashOk: boolean
  mapHashOk: boolean | null
  sourcemapOk: boolean | null
  detail: string
}

export interface PackageVerifyResult {
  packageId: string
  ticketId: string
  digestOk: boolean
  items: ItemVerifyResult[]
  matched: number
  missing: number
  mismatched: number
}

export interface RepairSlipInput {
  ticketId: string
  refId: string
  edition: string
  location: FaultLocation
  result: string
  crew: string
}

export interface RepairSlip extends RepairSlipInput {
  slipId: string
  issuedAt: string
  fingerprint: string
}

export interface SlipReceipt {
  slipId: string
  ticketId: string
  refId: string
  edition: string
  crew: string
  result: string
  acceptedAt: string
}

export interface WindowLedger {
  crews: string[]
  receipts: SlipReceipt[]
}

export type DispatchMode = '承接原班责任' | '整案受领'

export interface ReviewSegment {
  segmentId: string
  label: string
  source: '原范围' | '增补'
  status: '待核' | '已核'
  result: string | null
  crew: string | null
  submittedAt: string | null
  prefills: Array<{ crew: string; result: string; at: string }>
}

export type WorkKind = '试修复核' | '维修'

export interface WorkItem {
  refId: string
  edition: string
  location: FaultLocation
  kind: WorkKind
  ownerCrew: string
  evidence: { packageId: string; itemId: string; sourceTarget: SourceTarget }
  slipId: string | null
  segments: ReviewSegment[]
  closed: boolean
  closedAt: string | null
}

export interface RepairDispatch {
  dispatchId: string
  ticketId: string
  mode: DispatchMode
  originalCrew: string
  successorCrew: string
  items: WorkItem[]
  createdAt: string
}

export interface CaseWorkOrder {
  caseId: string
  ticketId: string
  status: '待接收' | '已接收'
  createdAt: string
  receivedAt: string | null
}

export function itemKey(refId: string, edition: string): string {
  return `${refId}@${edition}`
}

const SCRIPT_PATH_PATTERN = /^assets\/[A-Za-z0-9_.-]+\.js$/

// ---------- 基础工具 ----------

export function assertLocation(location: FaultLocation): void {
  if (!location || !SCRIPT_PATH_PATTERN.test(location.file) || location.file.includes('..')) {
    throw new Error('无效的发布脚本路径')
  }
  if (!Number.isSafeInteger(location.line) || location.line < 1) {
    throw new Error('行号必须是正整数')
  }
  if (!Number.isSafeInteger(location.column) || location.column < 1) {
    throw new Error('列号必须是正整数')
  }
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export async function digestOf(value: unknown): Promise<string> {
  return sha256Hex(stableJson(value))
}

// ---------- 极简 sourcemap 读取（VLQ），离线环境自带 ----------

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function decodeVLQ(segment: string): number[] {
  const values: number[] = []
  let accum = 0
  let shift = 0
  for (const char of segment) {
    const sextet = BASE64.indexOf(char)
    if (sextet < 0) throw new Error(`非法的 sourcemap 编码 ${char}`)
    accum += (sextet & 31) << shift
    const continued = (sextet & 32) !== 0
    if (continued) {
      shift += 5
    } else {
      const negative = (accum & 1) === 1
      const number = accum >> 1
      values.push(negative ? -number : number)
      accum = 0
      shift = 0
    }
  }
  return values
}

interface GeneratedSegment {
  genCol: number
  source: number | null
  srcLine: number | null
  srcCol: number | null
}

function parseMappings(mappings: string): GeneratedSegment[][] {
  // 按 sourcemap 规范：source/srcLine/srcCol/name 是跨行、跨分段持续维护的状态，
  // 生成列每行重置；字段不足 4 个的分段不产生新的源关联，沿用上一次状态。
  const result: GeneratedSegment[][] = []
  let source = 0
  let srcLine = 0
  let srcCol = 0
  for (const line of mappings.split(';')) {
    const segments: GeneratedSegment[] = []
    let genCol = 0
    if (line) {
      for (const token of line.split(',')) {
        const fields = decodeVLQ(token)
        genCol += fields[0]
        if (fields.length >= 4) {
          source += fields[1]
          srcLine += fields[2]
          srcCol += fields[3]
          segments.push({ genCol, source, srcLine, srcCol })
        } else {
          segments.push({ genCol, source: null, srcLine: null, srcCol: null })
        }
      }
    }
    result.push(segments)
  }
  return result
}

export function findOriginal(
  map: { sources: string[]; mappings: string },
  generatedLine0: number,
  generatedColumn0: number,
): SourceTarget | null {
  const lines = parseMappings(map.mappings)
  const lineSegments = lines[generatedLine0]
  if (!lineSegments) return null
  // 取列号不大于查询列的最后一个带源关联的分段（无映射分段本身不携带源信息）。
  let chosen: GeneratedSegment | null = null
  for (const segment of lineSegments) {
    if (segment.genCol > generatedColumn0) break
    if (segment.source !== null && segment.srcLine !== null && segment.srcCol !== null) {
      chosen = segment
    }
  }
  // 本行查询列之前还没有映射时，回退到此前最近一行的最后一个映射（与 node:module SourceMap 一致）。
  if (!chosen) {
    for (let back = generatedLine0 - 1; back >= 0 && !chosen; back -= 1) {
      for (let i = lines[back].length - 1; i >= 0; i -= 1) {
        const segment = lines[back][i]
        if (segment.source !== null && segment.srcLine !== null && segment.srcCol !== null) {
          chosen = segment
          break
        }
      }
    }
  }
  if (!chosen || chosen.source === null || chosen.srcLine === null || chosen.srcCol === null) {
    return null
  }
  const source = map.sources[chosen.source]
  if (!source) return null
  return { source, line: chosen.srcLine + 1, column: chosen.srcCol + 1 }
}

// ---------- 报错单 ----------

export function createTicket(school: string, ticketId: string, items: TicketItem[], now = new Date()): FaultTicket {
  if (!school.trim()) throw new Error('请填写学校名称')
  if (!ticketId.trim()) throw new Error('请填写报错单号')
  if (!items.length) throw new Error('报错单至少包含一个印次位置')
  const keys = new Set<string>()
  for (const item of items) {
    if (!item.refId.trim()) throw new Error('每个报错位置都要有件号')
    if (!item.edition.trim()) throw new Error('每个报错位置都要注明印次')
    assertLocation(item.location)
    const key = itemKey(item.refId.trim(), item.edition.trim())
    if (keys.has(key)) throw new Error(`同一报错单内件号+印次不能重复：${key}`)
    keys.add(key)
  }
  return {
    ticketId: ticketId.trim(),
    school: school.trim(),
    createdAt: now.toISOString(),
    items: items.map((item) => ({
      ...item,
      refId: item.refId.trim(),
      edition: item.edition.trim(),
      location: { ...item.location },
    })),
  }
}

// ---------- 证明包封存 ----------

export interface ReleaseMaterial {
  receipt: ReleaseReceipt
  scriptBytes: Uint8Array
  mapBytes: Uint8Array | null
}

export type ReleaseProvider = (edition: string, item: TicketItem) => Promise<ReleaseMaterial>

export type FileReader = (path: string) => Promise<Uint8Array | null>

export async function buildProofPackage(
  ticket: FaultTicket,
  provider: ReleaseProvider,
  now = new Date(),
): Promise<ProofPackage> {
  const items: PackageItem[] = []
  for (const [index, ticketItem] of ticket.items.entries()) {
    assertLocation(ticketItem.location)
    const material = await provider(ticketItem.edition, ticketItem)
    const deployed = material.receipt.deployed.find((entry) => entry.path === ticketItem.location.file)
    if (!deployed) throw new Error(`印次 ${ticketItem.edition} 的回执没有脚本 ${ticketItem.location.file}`)
    const scriptSha = await sha256Hex(material.scriptBytes)
    if (scriptSha !== deployed.sha256) {
      throw new Error(`印次 ${ticketItem.edition} 的脚本与签发回执不符`)
    }
    const mapEntry = material.receipt.maps.find((entry) => entry.path === `${ticketItem.location.file}.map`)
    const base: PackageItem = {
      itemId: `${ticket.ticketId}-${index + 1}`,
      ticketId: ticket.ticketId,
      refId: ticketItem.refId,
      edition: ticketItem.edition,
      location: ticketItem.location,
      status: '缺映射',
      reason: null,
      script: { path: `files/${ticketItem.edition}/${ticketItem.location.file}`, sha256: scriptSha },
      map: null,
      sourceTarget: null,
      receiptScriptSha256: deployed.sha256,
      receiptMapSha256: mapEntry?.sha256 ?? null,
    }
    if (!mapEntry) {
      items.push({ ...base, reason: '该印次签发回执中没有这处脚本的映射文件' })
      continue
    }
    if (!material.mapBytes) {
      throw new Error(`印次 ${ticketItem.edition} 回执登记了映射但取不到映射文件`)
    }
    const mapSha = await sha256Hex(material.mapBytes)
    if (mapSha !== mapEntry.sha256) {
      throw new Error(`印次 ${ticketItem.edition} 的映射与签发回执不符`)
    }
    let target: SourceTarget | null = null
    try {
      const parsed = JSON.parse(new TextDecoder().decode(material.mapBytes)) as {
        sources: string[]
        mappings: string
      }
      target = findOriginal(parsed, ticketItem.location.line - 1, ticketItem.location.column - 1)
    } catch (error) {
      throw new Error(`印次 ${ticketItem.edition} 的映射无法解析：${(error as Error).message}`)
    }
    if (!target) {
      items.push({ ...base, reason: '映射中没有这处生成位置对应的源文件条目' })
      continue
    }
    items.push({
      ...base,
      status: '已定位',
      map: { path: `files/${ticketItem.edition}/${ticketItem.location.file}.map`, sha256: mapSha },
      sourceTarget: target,
    })
  }
  const packageId = `PKG-${ticket.ticketId}-${now.getTime()}`
  const manifest = {
    packageId,
    ticketId: ticket.ticketId,
    school: ticket.school,
    createdAt: now.toISOString(),
    items,
  }
  return { ...manifest, digest: await digestOf(manifest) }
}

function manifestOf(pkg: ProofPackage): Omit<ProofPackage, 'digest'> {
  const { digest: _digest, ...manifest } = pkg
  return manifest
}

export async function verifyProofPackage(
  pkg: ProofPackage,
  reader: FileReader,
): Promise<PackageVerifyResult> {
  const digestOk = (await digestOf(manifestOf(pkg))) === pkg.digest
  const items: ItemVerifyResult[] = []
  for (const item of pkg.items) {
    const common = {
      itemId: item.itemId,
      refId: item.refId,
      edition: item.edition,
      location: item.location,
    }
    const scriptBytes = await reader(item.script.path)
    const scriptHashOk =
      !!scriptBytes &&
      (await sha256Hex(scriptBytes)) === item.script.sha256 &&
      item.script.sha256 === item.receiptScriptSha256
    if (!digestOk) {
      items.push({
        ...common,
        status: '不匹配',
        scriptHashOk,
        mapHashOk: null,
        sourcemapOk: null,
        detail: '证明包清单摘要被破坏，材料不可信',
      })
      continue
    }
    if (!scriptHashOk) {
      items.push({
        ...common,
        status: '不匹配',
        scriptHashOk: false,
        mapHashOk: null,
        sourcemapOk: null,
        detail: '公开脚本哈希与清单或签发回执不一致',
      })
      continue
    }
    // 缺映射项永远不得被标成已定位：即使有人后来塞进映射也不采信。
    if (item.status === '缺映射' || !item.map || !item.sourceTarget) {
      items.push({
        ...common,
        status: '缺映射',
        scriptHashOk: true,
        mapHashOk: null,
        sourcemapOk: null,
        detail: item.reason ?? '取包时该位置缺少可核对的映射，未标记为已定位',
      })
      continue
    }
    const mapBytes = await reader(item.map.path)
    const mapHashOk =
      !!mapBytes &&
      (await sha256Hex(mapBytes)) === item.map.sha256 &&
      item.map.sha256 === item.receiptMapSha256
    if (!mapHashOk) {
      items.push({
        ...common,
        status: '不匹配',
        scriptHashOk: true,
        mapHashOk: false,
        sourcemapOk: null,
        detail: '映射哈希与清单或签发回执不一致（疑似混入其他印次的同名附件）',
      })
      continue
    }
    let sourcemapOk = false
    let detail = '映射回溯结果与封存记录不一致'
    try {
      const parsed = JSON.parse(new TextDecoder().decode(mapBytes as Uint8Array)) as {
        sources: string[]
        mappings: string
      }
      const target = findOriginal(parsed, item.location.line - 1, item.location.column - 1)
      sourcemapOk =
        !!target &&
        target.source === item.sourceTarget.source &&
        target.line === item.sourceTarget.line &&
        target.column === item.sourceTarget.column
      if (sourcemapOk && target) {
        detail = `回溯到 ${target.source}:${target.line}:${target.column}`
      }
    } catch (error) {
      detail = `映射无法解析：${(error as Error).message}`
    }
    items.push({
      ...common,
      status: sourcemapOk ? '匹配' : '不匹配',
      scriptHashOk: true,
      mapHashOk: true,
      sourcemapOk,
      detail,
    })
  }
  return {
    packageId: pkg.packageId,
    ticketId: pkg.ticketId,
    digestOk,
    items,
    matched: items.filter((entry) => entry.status === '匹配').length,
    missing: items.filter((entry) => entry.status === '缺映射').length,
    mismatched: items.filter((entry) => entry.status === '不匹配').length,
  }
}

// ---------- 离线试修签条 ----------

export function slipIdOf(input: RepairSlipInput): string {
  return `SLIP-${input.ticketId}-${input.refId}-${input.edition}`
}

export async function createRepairSlip(input: RepairSlipInput, now = new Date()): Promise<RepairSlip> {
  if (!input.result.trim()) throw new Error('试修结果不能为空')
  if (!input.crew.trim()) throw new Error('经手班组不能为空')
  assertLocation(input.location)
  const slipId = slipIdOf(input)
  const issuedAt = now.toISOString()
  const body = {
    slipId,
    ticketId: input.ticketId,
    refId: input.refId,
    edition: input.edition,
    location: input.location,
    result: input.result,
    crew: input.crew,
    issuedAt,
  }
  return { ...input, slipId, issuedAt, fingerprint: await digestOf(body) }
}

export async function verifySlipFingerprint(slip: RepairSlip): Promise<boolean> {
  const { fingerprint: _fingerprint, ...body } = slip
  return (await digestOf(body)) === slip.fingerprint
}

export async function acceptSlip(
  ledger: WindowLedger,
  ticket: FaultTicket,
  slip: RepairSlip,
  now = new Date(),
): Promise<{ ok: boolean; duplicated: boolean; message: string; receipt: SlipReceipt | null }> {
  if (!(await verifySlipFingerprint(slip))) {
    return { ok: false, duplicated: false, message: '签条指纹不符，文件可能被篡改', receipt: null }
  }
  if (slip.ticketId !== ticket.ticketId) {
    return { ok: false, duplicated: false, message: '签条不属于该报错单，不能核收', receipt: null }
  }
  const exact = ticket.items.find(
    (entry) => entry.refId === slip.refId && entry.edition === slip.edition,
  )
  if (!exact) {
    const sameRef = ticket.items.find((entry) => entry.refId === slip.refId)
    if (sameRef) {
      return {
        ok: false,
        duplicated: false,
        message: `件号相同但印次不符：签条来自 ${slip.edition}，报错单登记的是 ${sameRef.edition}`,
        receipt: null,
      }
    }
    return {
      ok: false,
      duplicated: false,
      message: '签条的件号与原报错单对不上，不能核收',
      receipt: null,
    }
  }
  const item = exact
  if (!ledger.crews.includes(slip.crew)) {
    return { ok: false, duplicated: false, message: `出具班组「${slip.crew}」不在可核对班组名录`, receipt: null }
  }
  const existing = ledger.receipts.find((receipt) => receipt.slipId === slip.slipId)
  if (existing) {
    return { ok: true, duplicated: true, message: '该签条已核收，重复交回仍为同一条收件', receipt: existing }
  }
  const key = itemKey(slip.refId, slip.edition)
  if (ledger.receipts.some((receipt) => itemKey(receipt.refId, receipt.edition) === key)) {
    return { ok: false, duplicated: false, message: '该报错位置已有核收签条，不能重复入账', receipt: null }
  }
  const receipt: SlipReceipt = {
    slipId: slip.slipId,
    ticketId: slip.ticketId,
    refId: slip.refId,
    edition: slip.edition,
    crew: slip.crew,
    result: slip.result,
    acceptedAt: now.toISOString(),
  }
  ledger.receipts.push(receipt)
  return { ok: true, duplicated: false, message: '签条已在原报错单核收', receipt }
}

// ---------- 整案工单 ----------

export function createCaseOrder(ticket: FaultTicket, now = new Date()): CaseWorkOrder {
  return {
    caseId: `CASE-${ticket.ticketId}`,
    ticketId: ticket.ticketId,
    status: '待接收',
    createdAt: now.toISOString(),
    receivedAt: null,
  }
}

export function receiveCaseOrder(order: CaseWorkOrder, now = new Date()): CaseWorkOrder {
  if (order.status === '已接收') return order
  return { ...order, status: '已接收', receivedAt: now.toISOString() }
}

// ---------- 派工 ----------

export interface DispatchInput {
  ticket: FaultTicket
  pkg: ProofPackage
  verification: PackageVerifyResult
  mode: DispatchMode
  originalCrew: string
  successorCrew: string
  ledger: WindowLedger
  now?: Date
}

function originalSegment(): ReviewSegment {
  return {
    segmentId: 'SEG-ORIGINAL',
    label: '原复核范围',
    source: '原范围',
    status: '待核',
    result: null,
    crew: null,
    submittedAt: null,
    prefills: [],
  }
}

export function createDispatch(input: DispatchInput): RepairDispatch {
  const { ticket, pkg, verification, mode, originalCrew, successorCrew, ledger } = input
  const now = input.now ?? new Date()
  if (![originalCrew, successorCrew].every((crew) => ledger.crews.includes(crew))) {
    throw new Error('派工班组必须在可核对班组名录内')
  }
  if (originalCrew === successorCrew) throw new Error('原班与接班班组不能是同一班组')
  const verifyByKey = new Map(
    verification.items.map((entry) => [itemKey(entry.refId, entry.edition), entry]),
  )
  const pkgByKey = new Map(
    pkg.items.map((entry) => [itemKey(entry.refId, entry.edition), entry]),
  )
  for (const item of ticket.items) {
    const key = itemKey(item.refId, item.edition)
    const result = verifyByKey.get(key)
    if (!result || result.status !== '匹配') {
      throw new Error(`件号 ${item.refId}（印次 ${item.edition}）缺少已核实的证明包证据，不能派工`)
    }
    const packaged = pkgByKey.get(key)
    if (!packaged || !packaged.sourceTarget) {
      throw new Error(`件号 ${item.refId}（印次 ${item.edition}）证明包内没有源回溯记录`)
    }
  }
  const slips = new Map(
    ledger.receipts.map((receipt) => [itemKey(receipt.refId, receipt.edition), receipt]),
  )
  const workItems: WorkItem[] = ticket.items.map((item) => {
    const key = itemKey(item.refId, item.edition)
    const verified = verifyByKey.get(key) as ItemVerifyResult
    const packaged = pkgByKey.get(key) as PackageItem
    const slip = slips.get(key)
    const evidence = {
      packageId: verification.packageId,
      itemId: verified.itemId,
      sourceTarget: packaged.sourceTarget as SourceTarget,
    }
    const hasSlip = !!slip && slip.edition === item.edition
    if (mode === '承接原班责任') {
      if (hasSlip) {
        // 甲处：离线试修签条是既有接收凭据，只复核不再派维修，复核仍归原班。
        return {
          refId: item.refId,
          edition: item.edition,
          location: item.location,
          kind: '试修复核',
          ownerCrew: originalCrew,
          evidence,
          slipId: slip.slipId,
          segments: [originalSegment()],
          closed: false,
          closedAt: null,
        }
      }
      // 乙处：本次只给接班班组派乙的维修。
      return {
        refId: item.refId,
        edition: item.edition,
        location: item.location,
        kind: '维修',
        ownerCrew: successorCrew,
        evidence,
        slipId: null,
        segments: [originalSegment()],
        closed: false,
        closedAt: null,
      }
    }
    // 整案受领：甲乙都交接班班组；甲的试修结果随件做现场复核并由接班班组签字，乙下发维修。
    return {
      refId: item.refId,
      edition: item.edition,
      location: item.location,
      kind: hasSlip ? '试修复核' : '维修',
      ownerCrew: successorCrew,
      evidence,
      slipId: hasSlip ? slip.slipId : null,
      segments: [originalSegment()],
      closed: false,
      closedAt: null,
    }
  })
  return {
    dispatchId: `DSP-${ticket.ticketId}-${now.getTime()}`,
    ticketId: ticket.ticketId,
    mode,
    originalCrew,
    successorCrew,
    items: workItems,
    createdAt: now.toISOString(),
  }
}

// ---------- 复核预填、范围增补、提交与签收 ----------

function findWorkItem(dispatch: RepairDispatch, refId: string, edition?: string): WorkItem {
  const item = dispatch.items.find(
    (entry) => entry.refId === refId && (edition === undefined || entry.edition === edition),
  )
  if (!item) throw new Error(`派工中没有件号 ${refId}${edition ? `（印次 ${edition}）` : ''}`)
  return item
}

export function prefillReview(
  dispatch: RepairDispatch,
  refId: string,
  crew: string,
  result: string,
  now = new Date(),
): void {
  // 开工前两班都可把先填好的结果留在原单供回查，预填不构成正式复核结论。
  if (!crew.trim()) throw new Error('预填须注明班组')
  if (![dispatch.originalCrew, dispatch.successorCrew].includes(crew)) {
    throw new Error('只有参与本次交接的两个班组可以预填复核结果')
  }
  if (!result.trim()) throw new Error('预填结果不能为空')
  const item = findWorkItem(dispatch, refId)
  item.segments[0].prefills.push({ crew, result, at: now.toISOString() })
}

export function expandReviewScope(
  dispatch: RepairDispatch,
  refId: string,
  label: string,
): ReviewSegment {
  if (!label.trim()) throw new Error('增补范围须填写说明')
  const item = findWorkItem(dispatch, refId)
  const segment: ReviewSegment = {
    segmentId: `SEG-EXTRA-${item.segments.length}`,
    label: label.trim(),
    source: '增补',
    status: '待核',
    result: null,
    crew: null,
    submittedAt: null,
    prefills: [],
  }
  item.segments.push(segment)
  item.closed = false
  item.closedAt = null
  return segment
}

export function submitReview(
  dispatch: RepairDispatch,
  refId: string,
  segmentId: string,
  crew: string,
  result: string,
  now = new Date(),
): void {
  if (!result.trim()) throw new Error('复核结果不能为空')
  const item = findWorkItem(dispatch, refId)
  if (crew !== item.ownerCrew) {
    throw new Error(`班组「${crew}」对件号 ${refId} 只有查看权限，不能写入交接结果`)
  }
  const segment = item.segments.find((entry) => entry.segmentId === segmentId)
  if (!segment) throw new Error('复核范围中没有该分段')
  segment.status = '已核'
  segment.result = result.trim()
  segment.crew = crew
  segment.submittedAt = now.toISOString()
}

export function signOff(dispatch: RepairDispatch, refId: string, crew: string, now = new Date()): void {
  const item = findWorkItem(dispatch, refId)
  if (crew !== item.ownerCrew) {
    throw new Error(`班组「${crew}」不是件号 ${refId} 的负责班组，不能签收`)
  }
  const pending = item.segments.filter((segment) => segment.status !== '已核')
  if (pending.length) {
    throw new Error(`还有 ${pending.length} 段未核齐：${pending.map((segment) => segment.label).join('、')}`)
  }
  item.closed = true
  item.closedAt = now.toISOString()
}

export function verifiedScope(dispatch: RepairDispatch, refId: string): string[] {
  return findWorkItem(dispatch, refId)
    .segments.filter((segment) => segment.status === '已核')
    .map((segment) => segment.segmentId)
}
