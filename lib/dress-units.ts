import "server-only"

import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm"
import { db } from "@/lib/db"
import { dressUnits, dressUnitEvents, inventoryAdjustments, rentalRequests, storeItems, userProfiles } from "@/lib/db/schema"
import { countPhysicalUnits, nextUnitCondition, type UnitConditionAction, type DressUnitStatus } from "@/lib/dress-unit-rules"
import { HELD_UNIT_STATUSES, UNRESOLVED_LISTING_STATUSES } from "@/lib/rental-lifecycle"
import { blockingPeriodsForItem, getManilaToday, maximumConcurrentRentals } from "@/lib/rental-availability"
import { recheckInventoryConflicts } from "@/lib/inventory-conflicts"

export type UnitTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
export type UnitRow = typeof dressUnits.$inferSelect
type Result = { ok: true } | { ok: false; error: string }
const fail = (error: string) => ({ ok: false as const, error })
const RECONCILE_MESSAGE = "Identify the physical dresses for older active rentals in Inventory before changing stock or handing over another dress."

export async function loadUnitState(tx: UnitTransaction, itemId: string) {
  const units = await tx.select().from(dressUnits).where(eq(dressUnits.itemId, itemId)).orderBy(asc(dressUnits.createdAt), asc(dressUnits.code))
  const held = await tx.select({ id: rentalRequests.id, unitId: rentalRequests.unitId, status: rentalRequests.status, customerName: rentalRequests.customerName, startDate: rentalRequests.startDate, endDate: rentalRequests.endDate })
    .from(rentalRequests).where(and(eq(rentalRequests.itemId, itemId), inArray(rentalRequests.status, HELD_UNIT_STATUSES)))
  const unassigned = held.filter(r => !r.unitId)
  const counts = countPhysicalUnits(units)
  const assigned = new Set(held.flatMap(r => r.unitId ? [r.unitId] : []))
  const inconsistent = units.some(u => (u.status === "held") !== assigned.has(u.id)) || assigned.size !== held.length - unassigned.length
  return { units, held, unassigned, counts, inconsistent }
}

export function validateUnitState(state: Awaited<ReturnType<typeof loadUnitState>>, item: { inventoryCount: number; damagedCount: number }, allowUnassigned = false) {
  if (state.inconsistent || state.counts.inventoryCount !== item.inventoryCount || state.counts.damagedCount !== item.damagedCount)
    return "Inventory records do not match the listing's stock. Ask the administrator to reconcile inventory before proceeding."
  if (!allowUnassigned && state.unassigned.length) return RECONCILE_MESSAGE
  return null
}

export async function recordUnitEvent(tx: UnitTransaction, unit: UnitRow, next: DressUnitStatus, actor: string, action: string, reason: string, requestId?: string, eventId?: string) {
  if (next !== unit.status) {
    const [updated] = await tx.update(dressUnits).set({ status: next, updatedAt: new Date() })
      .where(and(eq(dressUnits.id, unit.id), eq(dressUnits.status, unit.status))).returning({ id: dressUnits.id })
    if (!updated) throw new Error("Dress condition changed concurrently")
  }
  await tx.insert(dressUnitEvents).values({ ...(eventId ? { id: eventId } : {}), unitId: unit.id, actorUserId: actor, requestId, action, reason, fromStatus: unit.status, toStatus: next })
}

export async function refreshUnitCounts(tx: UnitTransaction, itemId: string) {
  const units = await tx.select({ status: dressUnits.status }).from(dressUnits).where(eq(dressUnits.itemId, itemId))
  const counts = countPhysicalUnits(units)
  await tx.update(storeItems).set({ ...counts, updatedAt: new Date() }).where(eq(storeItems.id, itemId))
  return counts
}

async function lockOwnedListing(tx: UnitTransaction, owner: string, itemId: string) {
  const [profile] = await tx.select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
    .from(userProfiles).where(eq(userProfiles.userId, owner)).for("update")
  if (profile?.accountType !== "owner" || !profile.storeName) return null
  const [item] = await tx.select().from(storeItems).where(and(eq(storeItems.id, itemId), eq(storeItems.ownerUserId, owner), eq(storeItems.storeName, profile.storeName))).for("update")
  return item ?? null
}

export async function readOwnerInventory(owner: string) {
  return db.transaction(async tx => {
    const [profile] = await tx.select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName }).from(userProfiles).where(eq(userProfiles.userId, owner))
    if (profile?.accountType !== "owner" || !profile.storeName) return null
    const items = await tx.select({ id: storeItems.id, name: storeItems.name, isActive: storeItems.isActive, inventoryCount: storeItems.inventoryCount, damagedCount: storeItems.damagedCount })
      .from(storeItems).where(and(eq(storeItems.ownerUserId, owner), eq(storeItems.storeName, profile.storeName))).orderBy(desc(storeItems.isActive), asc(storeItems.name))
    const result = []
    for (const item of items) {
      const state = await loadUnitState(tx, item.id)
      result.push({ ...item, issue: validateUnitState(state, item, true), unassigned: state.unassigned,
        units: state.units.map(u => ({ id: u.id, code: u.code, status: u.status, heldBy: state.held.find(r => r.unitId === u.id)?.status ?? null })) })
    }
    return result
  }, { isolationLevel: "repeatable read", accessMode: "read only" })
}

export async function readOwnerUnitHistory(owner: string, unitId: string) {
  const [unit] = await db.select({ id: dressUnits.id })
    .from(dressUnits).innerJoin(storeItems, eq(dressUnits.itemId, storeItems.id))
    .innerJoin(userProfiles, and(eq(storeItems.ownerUserId, userProfiles.userId), eq(storeItems.storeName, userProfiles.storeName)))
    .where(and(eq(dressUnits.id, unitId), eq(storeItems.ownerUserId, owner), eq(userProfiles.accountType, "owner")))
  if (!unit) return null
  const events = await db.select({ id: dressUnitEvents.id, action: dressUnitEvents.action, reason: dressUnitEvents.reason, fromStatus: dressUnitEvents.fromStatus, toStatus: dressUnitEvents.toStatus, createdAt: dressUnitEvents.createdAt, requestId: dressUnitEvents.requestId, actorUserId: dressUnitEvents.actorUserId })
    .from(dressUnitEvents).where(eq(dressUnitEvents.unitId, unitId)).orderBy(desc(dressUnitEvents.createdAt))
  return events.map(e => ({ ...e, createdAt: e.createdAt.toISOString() }))
}

type UnitMutation = { action: UnitConditionAction | "add" | "reconcile"; itemId: string; unitId: string; requestId: string; quantity: number; reason: string; confirmed: boolean; clientId: string }

export async function mutateOwnerUnit(owner: string, input: UnitMutation): Promise<Result> {
  if (!input.confirmed || input.reason.length < 2 || input.reason.length > 500) return fail("Enter a reason and confirm the physical change.")
  const result = await db.transaction(async (tx): Promise<Result> => {
    const item = await lockOwnedListing(tx, owner, input.itemId)
    if (!item || !item.isActive) return fail("This active listing is not assigned to your shop.")
    const eventId = "unit-operation:" + input.clientId
    const [previous] = await tx.select({ unitId: dressUnitEvents.unitId, action: dressUnitEvents.action, reason: dressUnitEvents.reason, itemId: dressUnits.itemId, actor: dressUnitEvents.actorUserId, requestId: dressUnitEvents.requestId })
      .from(dressUnitEvents).innerJoin(dressUnits, eq(dressUnits.id, dressUnitEvents.unitId)).where(eq(dressUnitEvents.id, eventId))
    if (previous) {
      return previous.actor === owner && previous.itemId === item.id && previous.action === input.action && previous.reason === input.reason && (input.action === "add" || previous.unitId === input.unitId) && (input.action !== "reconcile" || previous.requestId === input.requestId)
        ? { ok: true } : fail("This operation ID was already used. Reload and try again.")
    }
    const state = await loadUnitState(tx, item.id)
    const issue = validateUnitState(state, item, input.action === "reconcile")
    if (issue) return fail(issue)

    if (input.action === "add") {
      if (!Number.isInteger(input.quantity) || input.quantity < 1 || item.inventoryCount + input.quantity > 1000) return fail("Total physical stock must stay between 0 and 1,000 units.")
      const created = await tx.insert(dressUnits).values(Array.from({ length: input.quantity }, () => ({ itemId: item.id, status: "available" as const }))).returning()
      await tx.insert(dressUnitEvents).values(created.map((u, i) => ({ id: i === 0 ? eventId : eventId + ":" + i, unitId: u.id, actorUserId: owner, action: "add", reason: input.reason, toStatus: "available" as const })))
      await refreshUnitCounts(tx, item.id)
      return { ok: true }
    }

    const unit = state.units.find(u => u.id === input.unitId)
    if (!unit) return fail("Choose a dress belonging to this listing.")
    if (input.action === "reconcile") {
      const request = state.unassigned.find(r => r.id === input.requestId)
      if (!request || unit.status !== "available") return fail("Choose an unassigned active rental and a matching, unassigned physical dress.")
      const [updated] = await tx.update(rentalRequests).set({ unitId: unit.id }).where(and(eq(rentalRequests.id, request.id), eq(rentalRequests.ownerUserId, owner), isNull(rentalRequests.unitId), inArray(rentalRequests.status, HELD_UNIT_STATUSES))).returning({ id: rentalRequests.id })
      if (!updated) return fail("The rental has changed; refresh and try again.")
      await recordUnitEvent(tx, unit, "held", owner, "reconcile", input.reason, request.id, eventId)
      return { ok: true }
    }

    const next = nextUnitCondition(unit.status, input.action)
    if (!next) return fail("That action is not allowed for this dress's current condition.")
    if (input.action === "retire") {
      const requests = await tx.select({ status: rentalRequests.status, startDate: rentalRequests.startDate, endDate: rentalRequests.endDate }).from(rentalRequests)
        .where(and(eq(rentalRequests.itemId, item.id), inArray(rentalRequests.status, UNRESOLVED_LISTING_STATUSES)))
      const today = getManilaToday()
      const through = requests.reduce((end, r) => r.endDate > end ? r.endDate : end, today)
      const required = maximumConcurrentRentals(blockingPeriodsForItem(requests, through, today).filter(r => r.endDate >= today))
      const remaining = item.inventoryCount - 1 - item.damagedCount + (unit.status === "damaged" || unit.status === "cleaning" ? 1 : 0)
      if (required > remaining) return fail("Removing this dress would leave insufficient stock for existing rentals or reservations. Resolve those commitments first.")
    }

    await recordUnitEvent(tx, unit, next, owner, input.action, input.reason, undefined, eventId)
    const counts = await refreshUnitCounts(tx, item.id)
    if ((input.action === "damage" && counts.damagedCount > item.damagedCount) || input.action === "repair") {
      await tx.insert(inventoryAdjustments).values({ id: eventId, itemId: item.id, ownerUserId: owner,
        kind: input.action === "repair" ? "repair" : "damage_report", previousDamagedCount: item.damagedCount, newDamagedCount: counts.damagedCount,
        previousInventoryCount: item.inventoryCount, newInventoryCount: counts.inventoryCount, reason: input.reason, reportedByUserId: owner })
    }
    return { ok: true }
  })
  if (result.ok) await recheckInventoryConflicts([input.itemId])
  return result
}

export async function getOwnedPickupUnitChoices(owner: string, itemIds: string[]) {
  if (!itemIds.length) return []
  return db.select({ id: dressUnits.id, code: dressUnits.code, itemId: dressUnits.itemId, status: dressUnits.status })
    .from(dressUnits).innerJoin(storeItems, eq(dressUnits.itemId, storeItems.id))
    .where(and(eq(storeItems.ownerUserId, owner), inArray(dressUnits.itemId, itemIds))).orderBy(asc(dressUnits.code))
}
