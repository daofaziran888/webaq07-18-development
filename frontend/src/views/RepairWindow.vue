<template>
  <section class="page">
    <header class="page-head">
      <div>
        <h2>维修窗口</h2>
        <p class="page-desc">按报错单离线核证诊断证明包、核收离线试修签条、办理派工与复核签收。证明包为内部材料，不进入印务窗口的公开交付。</p>
      </div>
      <button type="button" class="btn" @click="resetAll">重置本地窗口数据</button>
    </header>
    <p v-if="message" role="status" :class="{ 'msg-error': messageError }">{{ message }}</p>

    <!-- 报错单 -->
    <h3>一、报错单</h3>
    <form class="filter-bar" @submit.prevent="addTicket">
      <label class="filter-item">学校<input v-model.trim="ticketDraft.school" required></label>
      <label class="filter-item">报错单号<input v-model.trim="ticketDraft.ticketId" required></label>
      <template v-for="(row, index) in ticketDraft.items" :key="index">
        <label class="filter-item">件号<input v-model.trim="row.refId" required></label>
        <label class="filter-item">印次<input v-model.trim="row.edition" required></label>
        <label class="filter-item">脚本<input v-model.trim="row.file" placeholder="assets/app.js" required></label>
        <label class="filter-item">行<input v-model.number="row.line" type="number" min="1" required></label>
        <label class="filter-item">列<input v-model.number="row.column" type="number" min="1" required></label>
        <button type="button" class="btn" @click="removeTicketRow(index)" :disabled="ticketDraft.items.length <= 1">删行</button>
      </template>
      <button type="button" class="btn" @click="addTicketRow">增加位置</button>
      <button class="btn primary" type="submit">登记报错单</button>
    </form>
    <div class="table-scroll"><table class="data-table">
      <thead><tr><th>报错单号</th><th>学校</th><th>件号</th><th>印次</th><th>位置</th></tr></thead>
      <tbody>
        <template v-for="ticket in state.tickets" :key="ticket.ticketId">
          <tr v-for="item in ticket.items" :key="`${ticket.ticketId}-${item.refId}-${item.edition}`">
            <td>{{ ticket.ticketId }}</td><td>{{ ticket.school }}</td><td>{{ item.refId }}</td><td>{{ item.edition }}</td>
            <td>{{ item.location.file }}:{{ item.location.line }}:{{ item.location.column }}</td>
          </tr>
        </template>
        <tr v-if="!state.tickets.length"><td colspan="5">暂无报错单</td></tr>
      </tbody>
    </table></div>

    <!-- 证明包导入与离线核验 -->
    <h3>二、诊断证明包离线核验</h3>
    <form class="filter-bar" @submit.prevent="importPackage">
      <label class="filter-item">选择证明包整个目录
        <input type="file" ref="packageInput" directory webkitdirectory required>
      </label>
      <button class="btn primary" type="submit">导入并离线核验</button>
    </form>
    <div class="table-scroll"><table class="data-table">
      <thead><tr><th>证明包</th><th>报错单</th><th>摘要</th><th>件号/印次/位置</th><th>核验结论</th><th>明细</th></tr></thead>
      <tbody>
        <template v-for="verification in state.verifications" :key="verification.packageId">
          <tr v-for="item in verification.items" :key="`${verification.packageId}-${item.itemId}`">
            <td>{{ verification.packageId }}</td><td>{{ verification.ticketId }}</td>
            <td>{{ verification.digestOk ? '一致' : '被破坏' }}</td>
            <td>{{ item.refId }} / {{ item.edition }} / {{ item.location.file }}:{{ item.location.line }}:{{ item.location.column }}</td>
            <td :class="verifyClass(item.status)">{{ item.status }}</td><td>{{ item.detail }}</td>
          </tr>
        </template>
        <tr v-if="!state.verifications.length"><td colspan="6">尚未导入证明包</td></tr>
      </tbody>
    </table></div>

    <!-- 签条核收 -->
    <h3>三、离线试修签条核收</h3>
    <form class="filter-bar" @submit.prevent="acceptSlipFile">
      <label class="filter-item">对应报错单
        <select v-model="slipTicketId" required>
          <option disabled value="">选择报错单</option>
          <option v-for="ticket in state.tickets" :key="ticket.ticketId" :value="ticket.ticketId">{{ ticket.ticketId }}</option>
        </select>
      </label>
      <label class="filter-item">签条文件<input type="file" ref="slipInput" accept=".json,application/json" required></label>
      <button class="btn primary" type="submit">核收签条</button>
    </form>
    <p class="page-desc">可核对班组名录：{{ state.ledger.crews.join('、') }}</p>
    <div class="table-scroll"><table class="data-table">
      <thead><tr><th>签条号</th><th>报错单</th><th>件号</th><th>原印次</th><th>出具班组</th><th>试修结果</th><th>核收时间</th></tr></thead>
      <tbody>
        <tr v-for="receipt in state.ledger.receipts" :key="receipt.slipId">
          <td>{{ receipt.slipId }}</td><td>{{ receipt.ticketId }}</td><td>{{ receipt.refId }}</td><td>{{ receipt.edition }}</td>
          <td>{{ receipt.crew }}</td><td>{{ receipt.result }}</td><td>{{ receipt.acceptedAt }}</td>
        </tr>
        <tr v-if="!state.ledger.receipts.length"><td colspan="7">暂无核收记录</td></tr>
      </tbody>
    </table></div>

    <!-- 整案工单 -->
    <h3>四、交班整案工单</h3>
    <form class="filter-bar" @submit.prevent="openCase">
      <label class="filter-item">报错单
        <select v-model="caseTicketId" required>
          <option disabled value="">选择报错单</option>
          <option v-for="ticket in state.tickets" :key="ticket.ticketId" :value="ticket.ticketId">{{ ticket.ticketId }}</option>
        </select>
      </label>
      <button class="btn" type="submit">生成整案工单（待接收）</button>
    </form>
    <div class="table-scroll"><table class="data-table">
      <thead><tr><th>工单号</th><th>报错单</th><th>状态</th><th>接收时间</th><th>办理</th></tr></thead>
      <tbody>
        <tr v-for="order in state.caseOrders" :key="order.caseId">
          <td>{{ order.caseId }}</td><td>{{ order.ticketId }}</td><td>{{ order.status }}</td><td>{{ order.receivedAt ?? '—' }}</td>
          <td><button type="button" class="btn" :disabled="order.status === '已接收'" @click="receiveOrder(order.caseId)">接收</button></td>
        </tr>
        <tr v-if="!state.caseOrders.length"><td colspan="5">暂无整案工单</td></tr>
      </tbody>
    </table></div>

    <!-- 派工 -->
    <h3>五、补齐后派工</h3>
    <form class="filter-bar" @submit.prevent="dispatch">
      <label class="filter-item">报错单
        <select v-model="dispatchDraft.ticketId" required>
          <option disabled value="">选择报错单</option>
          <option v-for="ticket in state.tickets" :key="ticket.ticketId" :value="ticket.ticketId">{{ ticket.ticketId }}</option>
        </select>
      </label>
      <label class="filter-item">受领办法
        <select v-model="dispatchDraft.mode" required>
          <option>承接原班责任</option><option>整案受领</option>
        </select>
      </label>
      <label class="filter-item">原班班组<input v-model.trim="dispatchDraft.originalCrew" required></label>
      <label class="filter-item">接班班组<input v-model.trim="dispatchDraft.successorCrew" required></label>
      <button class="btn primary" type="submit">生成派工</button>
    </form>

    <div v-for="dsp in state.dispatches" :key="dsp.dispatchId" class="dispatch-card">
      <h4>{{ dsp.dispatchId }}｜报错单 {{ dsp.ticketId }}｜办法：{{ dsp.mode }}｜原班 {{ dsp.originalCrew }} / 接班 {{ dsp.successorCrew }}</h4>
      <div class="table-scroll"><table class="data-table">
        <thead><tr><th>件号</th><th>原印次</th><th>作业类型</th><th>负责班组</th><th>甲处签条凭据</th><th>原印次证据</th><th>已核范围</th><th>结案</th></tr></thead>
        <tbody>
          <tr v-for="work in dsp.items" :key="`${dsp.dispatchId}-${work.refId}-${work.edition}`">
            <td>{{ work.refId }}</td><td>{{ work.edition }}</td><td>{{ work.kind }}</td><td>{{ work.ownerCrew }}</td>
            <td>{{ work.slipId ?? '—' }}</td>
            <td>{{ work.evidence.packageId }} / {{ work.evidence.sourceTarget.source }}:{{ work.evidence.sourceTarget.line }}:{{ work.evidence.sourceTarget.column }}</td>
            <td>{{ verifiedScope(dsp, work.refId).join('、') || '未核' }}</td>
            <td>{{ work.closed ? `已结案（${work.closedAt}）` : '未结案' }}</td>
          </tr>
        </tbody>
      </table></div>

      <div v-for="work in dsp.items" :key="`panel-${dsp.dispatchId}-${work.refId}`" class="review-panel">
        <h5>件号 {{ work.refId }}（{{ work.edition }}）— 负责班组 {{ work.ownerCrew }}</h5>
        <p v-if="work.segments[0].prefills.length" class="page-desc">
          开工前预填（供回查）：
          <span v-for="(pre, i) in work.segments[0].prefills" :key="i">［{{ pre.crew }}：{{ pre.result }}］</span>
        </p>
        <form class="filter-bar" @submit.prevent="doPrefill(dsp.dispatchId, work.refId)">
          <label class="filter-item">预填班组<input v-model.trim="reviewDrafts[dsp.dispatchId][work.refId].prefillCrew" required></label>
          <label class="filter-item">预填结果<input v-model.trim="reviewDrafts[dsp.dispatchId][work.refId].prefillResult" required></label>
          <button class="btn" type="submit">保存预填</button>
        </form>
        <form class="filter-bar" @submit.prevent="doExpand(dsp.dispatchId, work.refId)">
          <label class="filter-item">增补复核范围说明<input v-model.trim="reviewDrafts[dsp.dispatchId][work.refId].expandLabel" required></label>
          <button class="btn" type="submit">扩大复核范围</button>
        </form>
        <div v-for="segment in work.segments" :key="segment.segmentId" class="segment-row">
          <span>{{ segment.label }}（{{ segment.source }}）— {{ segment.status }} {{ segment.crew ? `/ ${segment.crew}` : '' }} {{ segment.result ?? '' }}</span>
          <form class="filter-bar" @submit.prevent="doSubmit(dsp.dispatchId, work.refId, segment.segmentId)">
            <label class="filter-item">提交班组<input v-model.trim="reviewDrafts[dsp.dispatchId][work.refId].submitCrew" required></label>
            <label class="filter-item">复核结果<input v-model.trim="reviewDrafts[dsp.dispatchId][work.refId].submitResult" required></label>
            <button class="btn" type="submit" :disabled="segment.status === '已核'">提交本段</button>
          </form>
        </div>
        <form class="filter-bar" @submit.prevent="doSignOff(dsp.dispatchId, work.refId)">
          <label class="filter-item">签收班组<input v-model.trim="reviewDrafts[dsp.dispatchId][work.refId].signCrew" required></label>
          <button class="btn primary" type="submit" :disabled="work.closed">签收结案</button>
        </form>
      </div>
    </div>
    <p v-if="!state.dispatches.length" class="page-desc">派工要求报错单全部证明项核验为「匹配」；核收签条不会自动派工。</p>
  </section>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue'
import {
  acceptSlip,
  createCaseOrder,
  createDispatch,
  createTicket,
  expandReviewScope,
  prefillReview,
  receiveCaseOrder,
  signOff,
  submitReview,
  verifiedScope,
  verifyProofPackage,
  type DispatchMode,
  type RepairDispatch,
  type RepairSlip,
} from '@/diagnostic/core'
import { loadState, saveState, type RepairWindowState } from '@/diagnostic/window-store'

interface TicketRow {
  refId: string
  edition: string
  file: string
  line: number
  column: number
}

const state = ref<RepairWindowState>(loadState())
const message = ref('')
const messageError = ref(false)
const packageInput = ref<HTMLInputElement | null>(null)
const slipInput = ref<HTMLInputElement | null>(null)
const slipTicketId = ref('')
const caseTicketId = ref('')

function emptyTicketRow(): TicketRow {
  return { refId: '', edition: '', file: 'assets/app.js', line: 1, column: 1 }
}

const ticketDraft = reactive<{ school: string; ticketId: string; items: TicketRow[] }>({
  school: '',
  ticketId: '',
  items: [emptyTicketRow(), emptyTicketRow()],
})

const dispatchDraft = reactive<{
  ticketId: string
  mode: DispatchMode
  originalCrew: string
  successorCrew: string
}>({ ticketId: '', mode: '承接原班责任', originalCrew: '甲维修班', successorCrew: '乙接班班' })

// 每个派工/件号各自的表单输入。
const reviewDrafts = reactive<Record<string, Record<string, {
  prefillCrew: string
  prefillResult: string
  expandLabel: string
  submitCrew: string
  submitResult: string
  signCrew: string
}>>>({})

function ensureDraft(dispatchId: string, refId: string) {
  if (!reviewDrafts[dispatchId]) reviewDrafts[dispatchId] = {}
  if (!reviewDrafts[dispatchId][refId]) {
    reviewDrafts[dispatchId][refId] = {
      prefillCrew: '', prefillResult: '', expandLabel: '', submitCrew: '', submitResult: '', signCrew: '',
    }
  }
}

// 从 localStorage 恢复的历史派工也要有表单草稿。
for (const dsp of state.value.dispatches) {
  for (const work of dsp.items) ensureDraft(dsp.dispatchId, work.refId)
}

function persist(): void {
  saveState(state.value)
}

function notify(text: string, isError = false): void {
  message.value = text
  messageError.value = isError
}

function addTicketRow(): void {
  ticketDraft.items.push(emptyTicketRow())
}

function removeTicketRow(index: number): void {
  ticketDraft.items.splice(index, 1)
}

function addTicket(): void {
  try {
    const ticket = createTicket(
      ticketDraft.school,
      ticketDraft.ticketId,
      ticketDraft.items.map((row) => ({
        refId: row.refId,
        edition: row.edition,
        location: { file: row.file, line: Number(row.line), column: Number(row.column) },
      })),
    )
    const existing = state.value.tickets.findIndex((entry) => entry.ticketId === ticket.ticketId)
    if (existing >= 0) throw new Error('报错单号已存在')
    state.value.tickets.push(ticket)
    persist()
    ticketDraft.school = ''
    ticketDraft.ticketId = ''
    ticketDraft.items = [emptyTicketRow(), emptyTicketRow()]
    notify(`报错单 ${ticket.ticketId} 已登记`)
  } catch (error) {
    notify((error as Error).message, true)
  }
}

async function readDirectory(input: HTMLInputElement): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>()
  const entries = Array.from(input.files ?? [])
  await Promise.all(
    entries.map(async (file) => {
      const relativePath = (file as File & { webkitRelativePath: string }).webkitRelativePath
      const parts = relativePath.split('/')
      const inside = parts.slice(1).join('/')
      files.set(inside, new Uint8Array(await file.arrayBuffer()))
    }),
  )
  return files
}

async function importPackage(): Promise<void> {
  try {
    const input = packageInput.value
    if (!input?.files?.length) throw new Error('请先选择证明包目录')
    const files = await readDirectory(input)
    const manifestBytes = files.get('package.json')
    if (!manifestBytes) throw new Error('目录中缺少 package.json 清单')
    const pkg = JSON.parse(new TextDecoder().decode(manifestBytes))
    const verification = await verifyProofPackage(pkg, async (path) => files.get(path) ?? null)
    if (state.value.packages.every((entry) => entry.packageId !== pkg.packageId)) {
      state.value.packages.push(pkg)
    }
    state.value.verifications = state.value.verifications.filter((entry) => entry.packageId !== pkg.packageId)
    state.value.verifications.push(verification)
    persist()
    notify(`证明包 ${pkg.packageId} 核验完成：匹配 ${verification.matched}、缺映射 ${verification.missing}、不匹配 ${verification.mismatched}`)
  } catch (error) {
    notify((error as Error).message, true)
  } finally {
    if (packageInput.value) packageInput.value.value = ''
  }
}

function verifyClass(status: string): Record<string, boolean> {
  return {
    'verify-match': status === '匹配',
    'verify-missing': status === '缺映射',
    'verify-mismatch': status === '不匹配',
  }
}

async function acceptSlipFile(): Promise<void> {
  try {
    const input = slipInput.value
    const file = input?.files?.[0]
    if (!file) throw new Error('请选择签条 JSON 文件')
    if (!slipTicketId.value) throw new Error('请先选择对应报错单')
    const ticket = state.value.tickets.find((entry) => entry.ticketId === slipTicketId.value)
    if (!ticket) throw new Error('找不到该报错单')
    const slip = JSON.parse(await file.text()) as RepairSlip
    const outcome = await acceptSlip(state.value.ledger, ticket, slip)
    persist()
    notify(outcome.message, !outcome.ok)
  } catch (error) {
    notify((error as Error).message, true)
  } finally {
    if (slipInput.value) slipInput.value.value = ''
  }
}

function openCase(): void {
  try {
    const ticket = state.value.tickets.find((entry) => entry.ticketId === caseTicketId.value)
    if (!ticket) throw new Error('请选择报错单')
    if (state.value.caseOrders.some((order) => order.ticketId === ticket.ticketId)) {
      throw new Error('该报错单已有整案工单')
    }
    state.value.caseOrders.push(createCaseOrder(ticket))
    persist()
    notify('整案工单已生成，状态为待接收')
  } catch (error) {
    notify((error as Error).message, true)
  }
}

function receiveOrder(caseId: string): void {
  const order = state.value.caseOrders.find((entry) => entry.caseId === caseId)
  if (!order) return
  const received = receiveCaseOrder(order)
  Object.assign(order, received)
  persist()
  notify(`工单 ${caseId} 已接收`)
}

function dispatch(): void {
  try {
    const ticket = state.value.tickets.find((entry) => entry.ticketId === dispatchDraft.ticketId)
    if (!ticket) throw new Error('请选择报错单')
    const ticketPackages = state.value.packages.filter((pkg) => pkg.ticketId === ticket.ticketId)
    const latest = ticketPackages[ticketPackages.length - 1]
    if (!latest) throw new Error('该报错单还没有导入过证明包')
    const packageVerifications = state.value.verifications.filter(
      (entry) => entry.packageId === latest.packageId,
    )
    const verification = packageVerifications[packageVerifications.length - 1]
    if (!verification) throw new Error('缺少证明包核验结果')
    const created = createDispatch({
      ticket,
      pkg: latest,
      verification,
      mode: dispatchDraft.mode,
      originalCrew: dispatchDraft.originalCrew.trim(),
      successorCrew: dispatchDraft.successorCrew.trim(),
      ledger: state.value.ledger,
    })
    state.value.dispatches.push(created)
    for (const work of created.items) ensureDraft(created.dispatchId, work.refId)
    persist()
    notify(`派工 ${created.dispatchId} 已生成；核收签条数量不变，签条核收本身不派工`)
  } catch (error) {
    notify((error as Error).message, true)
  }
}

function findDispatch(dispatchId: string): RepairDispatch {
  const dispatchEntry = state.value.dispatches.find((entry) => entry.dispatchId === dispatchId)
  if (!dispatchEntry) throw new Error('找不到该派工')
  return dispatchEntry
}

function doPrefill(dispatchId: string, refId: string): void {
  try {
    ensureDraft(dispatchId, refId)
    const draft = reviewDrafts[dispatchId][refId]
    prefillReview(findDispatch(dispatchId), refId, draft.prefillCrew, draft.prefillResult)
    persist()
    notify('预填结果已留在原单供回查，尚未构成正式复核')
  } catch (error) {
    notify((error as Error).message, true)
  }
}

function doExpand(dispatchId: string, refId: string): void {
  try {
    ensureDraft(dispatchId, refId)
    const draft = reviewDrafts[dispatchId][refId]
    const segment = expandReviewScope(findDispatch(dispatchId), refId, draft.expandLabel)
    persist()
    notify(`已增补复核范围 ${segment.segmentId}，原范围试修记录仍有效，派工班组不变`)
  } catch (error) {
    notify((error as Error).message, true)
  }
}

function doSubmit(dispatchId: string, refId: string, segmentId: string): void {
  try {
    ensureDraft(dispatchId, refId)
    const draft = reviewDrafts[dispatchId][refId]
    submitReview(findDispatch(dispatchId), refId, segmentId, draft.submitCrew, draft.submitResult)
    persist()
    notify(`分段 ${segmentId} 已提交，当前已核范围：${verifiedScope(findDispatch(dispatchId), refId).join('、') || '无'}`)
  } catch (error) {
    notify((error as Error).message, true)
  }
}

function doSignOff(dispatchId: string, refId: string): void {
  try {
    ensureDraft(dispatchId, refId)
    const draft = reviewDrafts[dispatchId][refId]
    signOff(findDispatch(dispatchId), refId, draft.signCrew)
    persist()
    notify(`件号 ${refId} 已按全部核齐范围签收结案`)
  } catch (error) {
    notify((error as Error).message, true)
  }
}

function resetAll(): void {
  localStorage.removeItem('exam-proof-desk:repair-window:v1')
  state.value = loadState()
  Object.keys(reviewDrafts).forEach((key) => delete reviewDrafts[key])
  notify('维修窗口本地数据已重置')
}
</script>

<style scoped>
.msg-error {
  color: #b42318;
}
.verify-match {
  color: #067647;
  font-weight: 600;
}
.verify-missing {
  color: #b54708;
  font-weight: 600;
}
.verify-mismatch {
  color: #b42318;
  font-weight: 600;
}
.dispatch-card {
  border: 1px solid #d0d5dd;
  border-radius: 8px;
  padding: 12px;
  margin: 12px 0;
}
.review-panel {
  border-top: 1px dashed #d0d5dd;
  margin-top: 10px;
  padding-top: 8px;
}
.segment-row {
  margin: 8px 0;
}
h3 {
  margin-top: 24px;
}
</style>
