import "server-only"

import { randomUUID } from "node:crypto"
import { and, eq, inArray } from "drizzle-orm"
import { db } from "@/lib/db"
import {
  inventoryAdjustments,
  notifications,
  rentalRequests,
  rentalStatusHistory,
  storeItems,
} from "@/lib/db/schema"
import { getManilaToday } from "@/lib/rental-availability"
import {
  HELD_UNIT_STATUSES,
  RETURN_CONDITION_LABELS,
  RETURN_CONDITIONS,
  canTransitionRentalStatus,
  evaluatePickupConfirmation,
  formatManilaDate,
  isEarlyReturn,
} from "@/lib/rental-lifecycle"
import type { RentalActorRole, RentalStatus, ReturnCondition } from "@/lib/abang"
import { loadUnitState, validateUnitState, recordUnitEvent, refreshUnitCounts } from "@/lib/dress-units"
import { clearanceUnitStatus } from "@/lib/dress-unit-rules"
import { recheckInventoryConflicts } from "@/lib/inventory-conflicts"

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type OperationResult = { ok: true; itemId: string } | { ok: false; error: string }

const RETURN_CONDITION_OPTIONS = RETURN_CONDITIONS.map((condition) => condition.value)

function getObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {}
}

function readOptionalText(value: unknown, maximumLength: number) {
  if (value === undefined || value === null) return ""
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length <= maximumLength ? trimmed : null
}

async function insertStatusHistory(
  tx: DbTransaction,
  entry: {
    requestId: string
    fromStatus: RentalStatus | null
    toStatus: RentalStatus
    changedByUserId?: string | null
    changedByRole: RentalActorRole
    note?: string
    id?: string
    createdAt?: Date
  },
) {
  await tx.insert(rentalStatusHistory).values({
    id: entry.id ?? randomUUID(),
    requestId: entry.requestId,
    fromStatus: entry.fromStatus,
    toStatus: entry.toStatus,
    changedByUserId: entry.changedByUserId ?? null,
    changedByRole: entry.changedByRole,
    note: entry.note ?? null,
    createdAt: entry.createdAt ?? new Date(),
  }).onConflictDoNothing()
}

async function notify(
  tx: DbTransaction,
  values: {
    id: string
    userId: string
    type: "rental_due" | "message" | "rental_completed" | "rental_request" | "rental_status"
    title: string
    message: string
    relatedRequestId: string
  },
) {
  await tx.insert(notifications).values(values).onConflictDoNothing()
}

async function lockItemForUpdate(tx: DbTransaction, itemId: string) {
  const [item] = await tx
    .select({
      id: storeItems.id,
      ownerUserId: storeItems.ownerUserId,
      inventoryCount: storeItems.inventoryCount,
      damagedCount: storeItems.damagedCount,
    })
    .from(storeItems)
    .where(eq(storeItems.id, itemId))
    .for("update")
    .limit(1)
  return item ?? null
}

/**
 * Confirms an actual handover for an owner's Ready for Pickup reservation. The scheduled
 * Manila pickup date, the agreed end date, and the physical-unit guard are all enforced
 * from database state so a stale screen cannot bypass them.
 */
export async function confirmRentalPickupOperation(ownerUserId: string, requestId: string, unitId?: string): Promise<OperationResult> {
  const result = await db.transaction(async (tx): Promise<OperationResult> => {
    const [reference] = await tx.select({ itemId: rentalRequests.itemId }).from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId))).limit(1)
    if (!reference) return { ok: false as const, error: "Rental request not found." }
    const lockedItem = await lockItemForUpdate(tx, reference.itemId)
    if (!lockedItem || lockedItem.ownerUserId !== ownerUserId) return { ok: false as const, error: "Listing not found." }

    const [request] = await tx
      .select({
        id: rentalRequests.id,
        itemId: rentalRequests.itemId,
        unitId: rentalRequests.unitId,
        renterUserId: rentalRequests.renterUserId,
        itemName: rentalRequests.itemName,
        status: rentalRequests.status,
        startDate: rentalRequests.startDate,
        endDate: rentalRequests.endDate,
      })
      .from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId)))
      .for("update")
    if (!request) return { ok: false as const, error: "Rental request not found." }
    if (!canTransitionRentalStatus(request.status, "Ongoing")) {
      return { ok: false as const, error: "Only an item marked Ready for Pickup can be confirmed as collected." }
    }

    const itemStock = lockedItem
    if (!itemStock) {
      return { ok: false as const, error: "This listing could not be found, so pickup cannot be confirmed." }
    }

    const heldUnits = await tx
      .select({ id: rentalRequests.id, status: rentalRequests.status })
      .from(rentalRequests)
      .where(and(
        eq(rentalRequests.itemId, request.itemId),
        inArray(rentalRequests.status, HELD_UNIT_STATUSES),
      ))
    const pickupBlockedReason = evaluatePickupConfirmation({
      itemName: request.itemName,
      startDate: request.startDate,
      endDate: request.endDate,
      today: getManilaToday(),
      inventoryCount: itemStock.inventoryCount,
      damagedCount: itemStock.damagedCount,
      otherUnits: heldUnits.filter((unit) => unit.id !== request.id),
    })
    if (pickupBlockedReason) return { ok: false as const, error: pickupBlockedReason }

    const state = await loadUnitState(tx, request.itemId)
    const issue = validateUnitState(state, itemStock)
    if (issue) return { ok: false as const, error: issue }
    const unit = state.units.find(u => u.id === unitId && u.status === "available")
    if (!unit) return { ok: false as const, error: "Choose an available physical dress from this listing." }
    const now = new Date()
    const [updated] = await tx
      .update(rentalRequests)
      .set({ status: "Ongoing", unitId: unit.id, pickedUpAt: now, pickedUpByUserId: ownerUserId })
      .where(and(
        eq(rentalRequests.id, requestId),
        eq(rentalRequests.ownerUserId, ownerUserId),
        eq(rentalRequests.status, "Ready for Pickup"),
      ))
      .returning({ id: rentalRequests.id })
    if (!updated) return { ok: false as const, error: "This reservation has already been updated." }

    await recordUnitEvent(tx, unit, "held", ownerUserId, "pickup", "Physical dress handed to renter.", requestId)
    await insertStatusHistory(tx, {
      requestId,
      fromStatus: "Ready for Pickup",
      toStatus: "Ongoing",
      changedByUserId: ownerUserId,
      changedByRole: "owner",
      note: `Renter collected ${unit.code}. The rental is now ongoing.`,
    })
    await notify(tx, {
      id: `rental-status:${requestId}:picked-up`,
      userId: request.renterUserId,
      type: "rental_status",
      title: "Item pickup confirmed",
      message: `You have collected ${request.itemName}. Please return it by the agreed return deadline.`,
      relatedRequestId: requestId,
    })
    return { ok: true as const, itemId: request.itemId }
  })

  if (result.ok) await recheckInventoryConflicts([result.itemId])
  return result
}

/**
 * Records the physical return of an ongoing or overdue rental. Early returns keep the agreed
 * rental dates untouched, store the actual return time separately, and leave the unit held
 * for inspection and clearance.
 */
export async function recordRentalReturnOperation(ownerUserId: string, requestId: string): Promise<OperationResult> {
  const result = await db.transaction(async (tx): Promise<OperationResult> => {
    const [reference] = await tx
      .select({ itemId: rentalRequests.itemId })
      .from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId)))
      .limit(1)
    if (!reference) return { ok: false as const, error: "Rental request not found." }

    const lockedItem = await lockItemForUpdate(tx, reference.itemId)
    if (!lockedItem || lockedItem.ownerUserId !== ownerUserId) return { ok: false as const, error: "Listing not found." }

    const [request] = await tx
      .select({
        id: rentalRequests.id,
        itemId: rentalRequests.itemId,
        unitId: rentalRequests.unitId,
        renterUserId: rentalRequests.renterUserId,
        itemName: rentalRequests.itemName,
        status: rentalRequests.status,
        startDate: rentalRequests.startDate,
        endDate: rentalRequests.endDate,
      })
      .from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId)))
      .for("update")

    if (!request) return { ok: false as const, error: "Rental request not found." }
    if (request.status === "Returned") {
      return { ok: false as const, error: "This return has already been recorded." }
    }
    if (!canTransitionRentalStatus(request.status, "Returned")) {
      return { ok: false as const, error: "Only an ongoing or overdue rental can be recorded as returned." }
    }

    const state = await loadUnitState(tx, request.itemId)
    const issue = validateUnitState(state, lockedItem, true)
    if (issue) return { ok: false as const, error: issue }
    const unit = state.units.find(u => u.id === request.unitId && u.status === "held")
    if (!unit) return { ok: false as const, error: "Identify this rental's physical dress in Inventory first." }
    const now = new Date()
    const earlyReturn = isEarlyReturn(now, request.endDate)
    const [updatedRequest] = await tx
      .update(rentalRequests)
      .set({ status: "Returned", returnedAt: now, returnedByUserId: ownerUserId })
      .where(and(
        eq(rentalRequests.id, requestId),
        eq(rentalRequests.ownerUserId, ownerUserId),
        eq(rentalRequests.status, request.status),
      ))
      .returning({ id: rentalRequests.id })
    if (!updatedRequest) return { ok: false as const, error: "This rental has already been updated." }

    await recordUnitEvent(tx, unit, "held", ownerUserId, "return", "Returned to shop, awaiting inspection and clearance.", requestId)
    await insertStatusHistory(tx, {
      requestId,
      fromStatus: request.status,
      toStatus: "Returned",
      changedByUserId: ownerUserId,
      changedByRole: "owner",
      note: request.status === "Overdue"
        ? "Item returned after the return deadline. Awaiting inspection."
        : earlyReturn
          ? `Item returned early on ${formatManilaDate(now.toISOString())}. The original agreed rental period (${formatManilaDate(request.startDate)}–${formatManilaDate(request.endDate)}) is preserved; awaiting inspection.`
          : "Item physically returned. Awaiting inspection.",
    })
    await notify(tx, {
      id: `rental-status:${requestId}:returned`,
      userId: request.renterUserId,
      type: "rental_status",
      title: "Return recorded",
      message: earlyReturn
        ? `${request.itemName} was recorded as returned early. The shop will inspect its condition before completing the rental.`
        : `${request.itemName} was recorded as returned. The shop will inspect its condition before completing the rental.`,
      relatedRequestId: requestId,
    })
    return { ok: true as const, itemId: request.itemId }
  })

  if (result.ok) await recheckInventoryConflicts([result.itemId])
  return result
}

export async function submitReturnInspectionOperation(
  ownerUserId: string,
  requestId: string,
  input: unknown,
): Promise<OperationResult> {
  const values = getObject(input)
  const condition = typeof values.condition === "string" && RETURN_CONDITION_OPTIONS.includes(values.condition as ReturnCondition)
    ? (values.condition as ReturnCondition)
    : null
  const componentsComplete = values.componentsComplete
  const rentable = values.rentable
  const cleaningRequired = values.cleaningRequired === true
  const missingComponents = readOptionalText(values.missingComponents, 500)
  const damageDescription = readOptionalText(values.damageDescription, 1_000)
  const notes = readOptionalText(values.notes, 1_000)

  if (!condition) return { ok: false as const, error: "Choose the condition of the returned item." }
  if (typeof componentsComplete !== "boolean") {
    return { ok: false as const, error: "Confirm whether all components were returned." }
  }
  if (typeof rentable !== "boolean") {
    return { ok: false as const, error: "Confirm whether the item is fit to be rented again." }
  }
  if (missingComponents === null || damageDescription === null || notes === null) {
    return { ok: false as const, error: "Keep inspection notes within the allowed length." }
  }
  if (!componentsComplete && missingComponents.length < 2) {
    return { ok: false as const, error: "List the missing components." }
  }
  if (condition === "Incomplete" && componentsComplete) {
    return { ok: false as const, error: "Mark components as incomplete when the return condition is Incomplete." }
  }
  if (condition === "Damaged" && damageDescription.length < 2) {
    return { ok: false as const, error: "Describe the damage found on the item." }
  }
  if (values.cleaningRequired !== undefined && typeof values.cleaningRequired !== "boolean") return { ok: false, error: "Choose whether cleaning is necessary." }
  if (cleaningRequired && (rentable || condition === "Damaged" || condition === "Incomplete" || !componentsComplete)) return { ok: false, error: "A dress needing cleaning cannot be released as fit, or use cleaning to bypass damage or missing components." }
  if ((condition === "Damaged" || condition === "Incomplete" || !componentsComplete) && rentable) {
    return { ok: false as const, error: "A damaged or incomplete item cannot be marked fit to rent." }
  }

  const result = await db.transaction(async (tx): Promise<OperationResult> => {
    const [reference] = await tx.select({ itemId: rentalRequests.itemId }).from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId))).limit(1)
    if (!reference) return { ok: false as const, error: "Rental request not found." }
    const lockedItem = await lockItemForUpdate(tx, reference.itemId)
    if (!lockedItem || lockedItem.ownerUserId !== ownerUserId) return { ok: false as const, error: "Listing not found." }

    const [request] = await tx
      .select({
        id: rentalRequests.id,
        itemId: rentalRequests.itemId,
        unitId: rentalRequests.unitId,
        renterUserId: rentalRequests.renterUserId,
        itemName: rentalRequests.itemName,
        status: rentalRequests.status,
      })
      .from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId)))
      .for("update")
    if (!request) return { ok: false as const, error: "Rental request not found." }
    if (!canTransitionRentalStatus(request.status, "Clearance")) {
      return { ok: false as const, error: "Record the item return before submitting its inspection." }
    }

    const state = await loadUnitState(tx, request.itemId)
    const issue = validateUnitState(state, lockedItem, true)
    if (issue) return { ok: false as const, error: issue }
    const unit = state.units.find(u => u.id === request.unitId && u.status === "held")
    if (!unit) return { ok: false as const, error: "Identify this rental's physical dress in Inventory first." }
    const now = new Date()
    const [updated] = await tx
      .update(rentalRequests)
      .set({
        status: "Clearance",
        returnCondition: condition,
        componentsComplete,
        missingComponents: componentsComplete ? "" : missingComponents,
        damageDescription,
        inspectionNotes: notes,
        rentableAfterInspection: rentable,
        cleaningRequired,
        inspectedAt: now,
        inspectedByUserId: ownerUserId,
      })
      .where(and(
        eq(rentalRequests.id, requestId),
        eq(rentalRequests.ownerUserId, ownerUserId),
        eq(rentalRequests.status, "Returned"),
      ))
      .returning({ id: rentalRequests.id })
    if (!updated) return { ok: false as const, error: "This return has already been inspected." }

    await recordUnitEvent(tx, unit, "held", ownerUserId, "inspection", `Inspected: ${condition}; ${cleaningRequired ? "needs cleaning" : rentable ? "fit to rent after clearance" : "not fit to rent"}.${damageDescription ? " " + damageDescription : ""}`, requestId)
    await insertStatusHistory(tx, {
      requestId,
      fromStatus: "Returned",
      toStatus: "Clearance",
      changedByUserId: ownerUserId,
      changedByRole: "owner",
      note: `Inspection recorded: ${RETURN_CONDITION_LABELS[condition]}${componentsComplete ? ", complete components" : `, missing components (${missingComponents})`}; ${cleaningRequired ? "needs cleaning" : rentable ? "fit to rent again" : "not fit to rent"}.`,
    })
    await notify(tx, {
      id: `rental-status:${requestId}:inspected`,
      userId: request.renterUserId,
      type: "rental_status",
      title: "Return inspection recorded",
      message: `Your return for ${request.itemName} was inspected (${RETURN_CONDITION_LABELS[condition]}). It is now awaiting clearance.`,
      relatedRequestId: requestId,
    })
    return { ok: true as const, itemId: request.itemId }
  })

  if (result.ok) await recheckInventoryConflicts([result.itemId])
  return result
}

export async function completeRentalClearanceOperation(
  ownerUserId: string,
  requestId: string,
  confirmInput: unknown,
): Promise<OperationResult> {
  if (confirmInput !== true) {
    return { ok: false as const, error: "Confirm the return inspection before completing this rental." }
  }

  const result = await db.transaction(async (tx): Promise<OperationResult> => {
    const [reference] = await tx.select({ itemId: rentalRequests.itemId }).from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId))).limit(1)
    if (!reference) return { ok: false as const, error: "Rental request not found." }
    const lockedItem = await lockItemForUpdate(tx, reference.itemId)
    if (!lockedItem || lockedItem.ownerUserId !== ownerUserId) return { ok: false as const, error: "Listing not found." }

    const [request] = await tx
      .select({
        id: rentalRequests.id,
        itemId: rentalRequests.itemId,
        unitId: rentalRequests.unitId,
        renterUserId: rentalRequests.renterUserId,
        itemName: rentalRequests.itemName,
        status: rentalRequests.status,
        rentableAfterInspection: rentalRequests.rentableAfterInspection,
        cleaningRequired: rentalRequests.cleaningRequired,
        damageDescription: rentalRequests.damageDescription,
      })
      .from(rentalRequests)
      .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, ownerUserId)))
      .for("update")
    if (!request) return { ok: false as const, error: "Rental request not found." }
    if (!canTransitionRentalStatus(request.status, "Completed")) {
      return { ok: false as const, error: "Inspect the returned item and confirm clearance before completing this rental." }
    }
    if (request.rentableAfterInspection === null) {
      return { ok: false as const, error: "Complete the return inspection before completing this rental." }
    }

    const state = await loadUnitState(tx, request.itemId)
    const issue = validateUnitState(state, lockedItem, true)
    if (issue) return { ok: false as const, error: issue }
    const unit = state.units.find(u => u.id === request.unitId && u.status === "held")
    if (!unit) return { ok: false as const, error: "Identify this rental's physical dress in Inventory first." }
    const item = lockedItem
    const now = new Date()
    const nextStatus = clearanceUnitStatus(request.rentableAfterInspection, request.cleaningRequired)
    const damagedUnit = nextStatus === "damaged"

    const [updatedRequest] = await tx
      .update(rentalRequests)
      .set({ status: "Completed", clearedAt: now, clearedByUserId: ownerUserId, completedAt: now })
      .where(and(
        eq(rentalRequests.id, requestId),
        eq(rentalRequests.ownerUserId, ownerUserId),
        eq(rentalRequests.status, "Clearance"),
      ))
      .returning({ id: rentalRequests.id })
    if (!updatedRequest) return { ok: false as const, error: "This rental has already been updated." }

    await recordUnitEvent(tx, unit, nextStatus, ownerUserId, "clearance", nextStatus === "available" ? "Cleared and confirmed fit to rent." : nextStatus === "cleaning" ? "Rental cleared; cleaning required before reuse." : request.damageDescription?.trim() || "Cleared but not fit to rent.", requestId)
    const counts = await refreshUnitCounts(tx, request.itemId)
    if (damagedUnit) await tx.insert(inventoryAdjustments).values({
      id: `clearance-damage:${requestId}`, itemId: item.id, ownerUserId, kind: "clearance_damage",
      previousDamagedCount: item.damagedCount, newDamagedCount: counts.damagedCount,
      previousInventoryCount: item.inventoryCount, newInventoryCount: counts.inventoryCount,
      reason: request.damageDescription?.trim().slice(0, 1000) || "Returned unit was inspected and marked not fit to rent.",
      reportedByUserId: ownerUserId, createdAt: now,
    }).onConflictDoNothing()

    await insertStatusHistory(tx, {
      requestId,
      fromStatus: "Clearance",
      toStatus: "Completed",
      changedByUserId: ownerUserId,
      changedByRole: "owner",
      note: nextStatus === "cleaning" ? "Clearance confirmed. The dress remains unavailable until cleaning is completed." : damagedUnit
        ? "Clearance confirmed. Item is not fit to rent; the unit moved to damaged stock and stays unavailable."
        : "Clearance confirmed. Item is fit to rent and has been released back to available stock.",
    })
    await notify(tx, {
      id: `rental-completed:${requestId}:clearance`,
      userId: request.renterUserId,
      type: "rental_completed",
      title: "Rental completed",
      message: nextStatus !== "available"
        ? `Your rental of ${request.itemName} is complete. The shop recorded an inspection note for the returned item.`
        : `Your rental of ${request.itemName} is complete. You can now review the item.`,
      relatedRequestId: requestId,
    })
    return { ok: true as const, itemId: request.itemId }
  })

  if (result.ok) await recheckInventoryConflicts([result.itemId])
  return result
}
