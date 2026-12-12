import type {
  CaseWorkOrder,
  FaultTicket,
  PackageVerifyResult,
  ProofPackage,
  RepairDispatch,
  RepairSlip,
  SlipReceipt,
  WindowLedger,
} from './core'

// 维修窗口本地数据：报错单、导入的证明包与核验结果、班组名录/签条台账、派工、整案工单。
const BASE_KEY = 'exam-proof-desk:repair-window:v1'

export interface RepairWindowState {
  tickets: FaultTicket[]
  packages: ProofPackage[]
  verifications: PackageVerifyResult[]
  ledger: WindowLedger
  dispatches: RepairDispatch[]
  caseOrders: CaseWorkOrder[]
}

const DEFAULT_STATE: RepairWindowState = {
  tickets: [],
  packages: [],
  verifications: [],
  ledger: {
    crews: ['甲维修班', '乙接班班'],
    receipts: [],
  },
  dispatches: [],
  caseOrders: [],
}

export function loadState(): RepairWindowState {
  const raw = localStorage.getItem(BASE_KEY)
  if (!raw) return structuredClone(DEFAULT_STATE)
  const parsed = JSON.parse(raw) as Partial<RepairWindowState>
  return {
    tickets: parsed.tickets ?? [],
    packages: parsed.packages ?? [],
    verifications: parsed.verifications ?? [],
    ledger: parsed.ledger ?? structuredClone(DEFAULT_STATE).ledger,
    dispatches: parsed.dispatches ?? [],
    caseOrders: parsed.caseOrders ?? [],
  }
}

export function saveState(state: RepairWindowState): void {
  localStorage.setItem(BASE_KEY, JSON.stringify(state))
}

export function resetWindow(): RepairWindowState {
  localStorage.removeItem(BASE_KEY)
  return loadState()
}

export function findTicket(state: RepairWindowState, ticketId: string): FaultTicket | undefined {
  return state.tickets.find((ticket) => ticket.ticketId === ticketId)
}

export function upsertTicket(state: RepairWindowState, ticket: FaultTicket): void {
  const index = state.tickets.findIndex((entry) => entry.ticketId === ticket.ticketId)
  if (index >= 0) state.tickets[index] = ticket
  else state.tickets.push(ticket)
}

export function latestVerification(
  state: RepairWindowState,
  ticketId: string,
): { pkg: ProofPackage; verification: PackageVerifyResult } | null {
  for (let i = state.packages.length - 1; i >= 0; i -= 1) {
    const pkg = state.packages[i]
    if (pkg.ticketId !== ticketId) continue
    const matches = state.verifications.filter((entry) => entry.packageId === pkg.packageId)
    const verification = matches[matches.length - 1]
    if (verification) return { pkg, verification }
  }
  return null
}

export function receiptsForTicket(ledger: WindowLedger, ticketId: string): SlipReceipt[] {
  return ledger.receipts.filter((receipt) => receipt.ticketId === ticketId)
}

export type { RepairSlip }
