import type { RentalStatus, ReturnCondition } from "./abang"

// Statuses that hold a physical unit or a date-range commitment for an item.
export const DATE_RANGE_COMMITMENT_STATUSES = ["Pending Approval", "Approved", "Ready for Pickup"] as const
export const PHYSICALLY_OUT_STATUSES = ["Ongoing", "Overdue"] as const
export const INSPECTION_STATUSES = ["Returned", "Clearance"] as const
// Units a shop cannot hand to the next renter: out with a customer or still inside awaiting clearance.
export const HELD_UNIT_STATUSES = [...PHYSICALLY_OUT_STATUSES, ...INSPECTION_STATUSES] as const
export const CLOSED_STATUSES = ["Completed", "Declined", "Cancelled"] as const
export const CANCELLABLE_STATUSES = ["Pending Approval", "Approved", "Ready for Pickup"] as const
// Transactions that still need a decision, pickup, return, inspection, or clearance before a listing can be removed.
export const UNRESOLVED_LISTING_STATUSES = [
  ...DATE_RANGE_COMMITMENT_STATUSES,
  ...PHYSICALLY_OUT_STATUSES,
  ...INSPECTION_STATUSES,
] as const

export function countHeldUnits(requests: ReadonlyArray<{ status: string }>) {
  return requests.filter((request) => (HELD_UNIT_STATUSES as readonly string[]).includes(request.status)).length
}

/**
 * Explains why a pickup cannot be confirmed because no rentable physical unit is free.
 * Other reservations for later dates do not count: only units actually held right now do.
 */
export function describePickupInventoryBlock(input: {
  itemName: string
  inventoryCount: number
  damagedCount: number
  otherUnits: ReadonlyArray<{ status: string }>
}): string | null {
  const damaged = Math.min(Math.max(input.damagedCount, 0), input.inventoryCount)
  const held = input.otherUnits.filter((unit) => (HELD_UNIT_STATUSES as readonly string[]).includes(unit.status))
  if (input.inventoryCount - damaged - held.length >= 1) return null

  if (held.some((unit) => unit.status === "Overdue")) {
    return `Pickup is blocked: no rentable unit of ${input.itemName} is free while an overdue rental is still holding stock. Record that return and complete inspection and clearance first.`
  }
  if (held.some((unit) => unit.status === "Ongoing")) {
    return `Pickup is blocked: every rentable unit of ${input.itemName} is currently out with another renter.`
  }
  if (held.some((unit) => unit.status === "Returned" || unit.status === "Clearance")) {
    return `Pickup is blocked: the unit of ${input.itemName} is back but still awaiting inspection and clearance.`
  }
  return `Pickup is blocked: no rentable unit of ${input.itemName} is available because all units are marked damaged or unrentable.`
}

/** Formats a calendar date (YYYY-MM-DD) as a long Manila calendar date, e.g. "March 20, 2027". */
export function formatCalendarDateLong(date: string) {
  const parsed = new Date(`${date}T12:00:00.000Z`)
  if (Number.isNaN(parsed.getTime())) return date
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(parsed)
}

/**
 * Explains why an actual handover cannot be confirmed on a given Manila calendar day.
 * Preparing the dress early is allowed; only the pickup confirmation is date-bound.
 */
export function describePickupScheduleBlock(input: { startDate: string; endDate: string; today: string }): string | null {
  if (input.today < input.startDate) {
    return `This rental is scheduled for pickup on ${formatCalendarDateLong(input.startDate)}. Pickup cannot be confirmed before the scheduled date.`
  }
  if (input.today > input.endDate) {
    return `The agreed rental period ended on ${formatCalendarDateLong(input.endDate)}. Pickup can no longer be confirmed after the agreed end date.`
  }
  return null
}

/** Date rules first, then the existing physical-unit pickup guard. */
export function evaluatePickupConfirmation(input: {
  itemName: string
  startDate: string
  endDate: string
  today: string
  inventoryCount: number
  damagedCount: number
  otherUnits: ReadonlyArray<{ status: string }>
}): string | null {
  const scheduleBlock = describePickupScheduleBlock(input)
  if (scheduleBlock) return scheduleBlock
  return describePickupInventoryBlock({
    itemName: input.itemName,
    inventoryCount: input.inventoryCount,
    damagedCount: input.damagedCount,
    otherUnits: input.otherUnits,
  })
}

/** Explains why a listing cannot be removed while rental transactions are still unresolved. */
export function describeListingRemovalBlock(commitmentCount: number) {
  return `This dress has ${commitmentCount} existing rental ${commitmentCount === 1 ? "commitment" : "commitments"}. Resolve ${commitmentCount === 1 ? "this transaction" : "these transactions"} before removing the listing. You may pause new rentals in the meantime.`
}

/** True when the physical return happened before the agreed end date's Manila deadline. */
export function isEarlyReturn(returnedAt: Date | string, endDate: string) {
  const returned = returnedAt instanceof Date ? returnedAt : new Date(returnedAt)
  if (Number.isNaN(returned.getTime())) return false
  return returned.getTime() < getReturnDeadline(endDate).getTime()
}

export const ALLOWED_RENTAL_TRANSITIONS: Record<RentalStatus, readonly RentalStatus[]> = {
  "Pending Approval": ["Approved", "Declined", "Cancelled"],
  Approved: ["Ready for Pickup", "Cancelled"],
  "Ready for Pickup": ["Ongoing", "Cancelled"],
  Ongoing: ["Overdue", "Returned"],
  Overdue: ["Returned"],
  Returned: ["Clearance"],
  Clearance: ["Completed"],
  Completed: [],
  Declined: [],
  Cancelled: [],
}

export function canTransitionRentalStatus(from: RentalStatus, to: RentalStatus) {
  return ALLOWED_RENTAL_TRANSITIONS[from].includes(to)
}

export function isMessagingOpen(status: RentalStatus) {
  return status !== "Declined" && status !== "Cancelled" && status !== "Completed"
}

export function canRenterCancel(status: RentalStatus) {
  return (CANCELLABLE_STATUSES as readonly RentalStatus[]).includes(status)
}

/** The agreed return deadline: end of the agreed end date in Asia/Manila (UTC+8). */
export function getReturnDeadline(endDate: string): Date {
  return new Date(`${endDate}T23:59:59.999+08:00`)
}

export const RENTER_STATUS_DESCRIPTION: Record<RentalStatus, string> = {
  "Pending Approval": "Your rental request is waiting for the shop owner's approval.",
  Approved: "Your reservation has been approved. Please coordinate with the shop for pickup.",
  "Ready for Pickup": "Your item is ready for collection.",
  Ongoing: "You have collected the item. Please return it by the agreed return date.",
  Overdue: "Your rental period has ended. Please coordinate with the shop regarding the return.",
  Returned: "The shop has recorded your item's return.",
  Clearance: "Your return is being reviewed before the transaction is completed.",
  Completed: "Your rental transaction has been successfully completed.",
  Declined: "The shop declined this rental request. No pickup or rental will follow.",
  Cancelled: "This reservation was cancelled before the item was collected.",
}

export const RENTER_TIMELINE_STEPS: Array<{ status: RentalStatus; label: string }> = [
  { status: "Pending Approval", label: "Requested" },
  { status: "Approved", label: "Approved" },
  { status: "Ready for Pickup", label: "Ready for pickup" },
  { status: "Ongoing", label: "Ongoing" },
  { status: "Overdue", label: "Overdue" },
  { status: "Returned", label: "Returned" },
  { status: "Clearance", label: "Clearance review" },
  { status: "Completed", label: "Completed" },
]

const TIMELINE_RANK: Record<RentalStatus, number> = {
  "Pending Approval": 0,
  Approved: 1,
  "Ready for Pickup": 2,
  Ongoing: 3,
  Overdue: 4,
  Returned: 5,
  Clearance: 6,
  Completed: 7,
  Declined: -1,
  Cancelled: -1,
}

export function getTimelineStepState(stepStatus: RentalStatus, currentStatus: RentalStatus) {
  if (currentStatus === "Declined" || currentStatus === "Cancelled") return "skipped" as const
  if (stepStatus === currentStatus) return "current" as const
  if (TIMELINE_RANK[stepStatus] < TIMELINE_RANK[currentStatus]) return "done" as const
  return "upcoming" as const
}

export const RETURN_CONDITIONS: ReadonlyArray<{ value: ReturnCondition; label: string; description: string }> = [
  { value: "Good", label: "Good", description: "No issues found." },
  { value: "Minor Wear", label: "Minor wear", description: "Light wear that can be cleaned or handled." },
  { value: "Damaged", label: "Damaged", description: "Needs repair and should not be rented again yet." },
  { value: "Incomplete", label: "Incomplete", description: "Accessories or components are missing." },
]

export const RETURN_CONDITION_LABELS: Record<ReturnCondition, string> = {
  Good: "Good",
  "Minor Wear": "Minor wear",
  Damaged: "Damaged",
  Incomplete: "Incomplete",
}

export function formatManilaDateTime(value: string | null | undefined) {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date)
}

export function formatManilaDate(value: string | null | undefined) {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
  }).format(date)
}
