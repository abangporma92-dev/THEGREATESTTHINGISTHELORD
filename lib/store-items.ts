import "server-only"

import { randomUUID } from "node:crypto"
import { and, asc, desc, eq, inArray } from "drizzle-orm"
import { type Availability, type DamageReportPreview, type Item, type ItemStockBreakdown, type RentalReview } from "@/lib/abang"
import { db } from "@/lib/db"
import { getListingImageSrc } from "@/lib/listing-images"
import {
  DATE_RANGE_COMMITMENT_STATUSES,
  HELD_UNIT_STATUSES,
  INSPECTION_STATUSES,
  PHYSICALLY_OUT_STATUSES,
  UNRESOLVED_LISTING_STATUSES,
  countHeldUnits,
  describeListingRemovalBlock,
} from "@/lib/rental-lifecycle"
import {
  RESERVATION_CONFLICT_STATUSES,
  blockingPeriodsForItem,
  findUnfulfillableReservationsForInventory,
  getAvailableRentableUnits,
  getManilaToday,
  maximumConcurrentRentals,
} from "@/lib/rental-availability"
import { inventoryAdjustments, rentalRequests, rentalReviews, storeItems, userProfiles } from "@/lib/db/schema"
import { recheckInventoryConflicts } from "@/lib/inventory-conflicts"

export type OwnerStoreItemChanges = Partial<Pick<Item, "pricePerDay" | "availability" | "inventoryCount" | "description">> & {
  imagePathname?: string
  damagedCount?: number
}

type CatalogRow = {
  id: string
  name: string
  description: string
  category: string
  storeName: string
  storeLocation: string
  storeOwnerName: string
  imagePathname: string
  pricePerDay: number
  inventoryCount: number
  damagedCount: number
  availability: Availability
  isActive: boolean
}

const getCatalogImageSrc = getListingImageSrc
const ACTIVE_STOCK_STATUSES = [...DATE_RANGE_COMMITMENT_STATUSES, ...PHYSICALLY_OUT_STATUSES, ...INSPECTION_STATUSES]

function toRentalReview(row: {
  id: string
  requestId: string
  itemId: string
  reviewType: RentalReview["reviewType"]
  reviewerName: string
  rating: number
  comment: string
  createdAt: Date
}): RentalReview {
  return { ...row, createdAt: row.createdAt.toISOString() }
}

function toCatalogItem(row: CatalogRow, reviews: RentalReview[], stock: ItemStockBreakdown): Item {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    store: row.storeName,
    storeOwner: row.storeOwnerName,
    storeLocation: row.storeLocation,
    inventoryCount: row.inventoryCount,
    availability: row.availability,
    image: getCatalogImageSrc(row.imagePathname),
    pricePerDay: row.pricePerDay,
    reviews,
    stock,
  }
}

export function buildStockBreakdown(
  inventoryCount: number,
  damagedCount: number,
  requests: Array<{ id: string; status: string; startDate: string; endDate: string }>,
  today: string,
): ItemStockBreakdown {
  const rentedOut = requests.filter((request) => (PHYSICALLY_OUT_STATUSES as readonly string[]).includes(request.status)).length
  const overdue = requests.filter((request) => request.status === "Overdue").length
  const inInspection = requests.filter((request) => (INSPECTION_STATUSES as readonly string[]).includes(request.status)).length
  const damaged = Math.min(damagedCount, inventoryCount)
  const availableNow = Math.max(0, inventoryCount - damaged - rentedOut - inInspection)
  const upcomingCommitments = requests
    .filter((request) => (DATE_RANGE_COMMITMENT_STATUSES as readonly string[]).includes(request.status) && request.endDate >= today)
    .map((request) => ({ id: request.id, status: request.status, startDate: request.startDate, endDate: request.endDate }))
  const reservedUpcoming = Math.min(inventoryCount, maximumConcurrentRentals(upcomingCommitments))
  const heldCommitments = requests
    .filter((request) => (HELD_UNIT_STATUSES as readonly string[]).includes(request.status))
    .map((request) => ({ status: request.status, startDate: request.startDate, endDate: request.endDate }))
  const conflictingReservations = findUnfulfillableReservationsForInventory({
    inventoryCount,
    damagedCount,
    heldCommitments,
    reservations: upcomingCommitments,
    today,
  }).length

  return {
    total: inventoryCount,
    availableNow,
    reservedUpcoming,
    rentedOut,
    overdue,
    inInspection,
    damaged,
    conflictingReservations,
  }
}

const catalogSelection = {
  id: storeItems.id,
  name: storeItems.name,
  description: storeItems.description,
  category: storeItems.category,
  storeName: storeItems.storeName,
  storeLocation: storeItems.storeLocation,
  storeOwnerName: storeItems.storeOwnerName,
  imagePathname: storeItems.imagePathname,
  pricePerDay: storeItems.pricePerDay,
  inventoryCount: storeItems.inventoryCount,
  damagedCount: storeItems.damagedCount,
  availability: storeItems.availability,
  isActive: storeItems.isActive,
}

async function getStockBreakdownMap(itemIds: string[], today: string) {
  const stockByItem = new Map<string, ItemStockBreakdown>()
  if (itemIds.length === 0) return stockByItem

  const [itemRows, requestRows] = await Promise.all([
    db
      .select({ id: storeItems.id, inventoryCount: storeItems.inventoryCount, damagedCount: storeItems.damagedCount })
      .from(storeItems)
      .where(inArray(storeItems.id, itemIds)),
    db
      .select({
        id: rentalRequests.id,
        itemId: rentalRequests.itemId,
        status: rentalRequests.status,
        startDate: rentalRequests.startDate,
        endDate: rentalRequests.endDate,
      })
      .from(rentalRequests)
      .where(and(inArray(rentalRequests.itemId, itemIds), inArray(rentalRequests.status, ACTIVE_STOCK_STATUSES))),
  ])

  const requestsByItem = new Map<string, typeof requestRows>()
  for (const request of requestRows) {
    const list = requestsByItem.get(request.itemId) ?? []
    list.push(request)
    requestsByItem.set(request.itemId, list)
  }

  for (const item of itemRows) {
    stockByItem.set(
      item.id,
      buildStockBreakdown(item.inventoryCount, item.damagedCount, requestsByItem.get(item.id) ?? [], today),
    )
  }
  return stockByItem
}

export async function getStoreCatalog(): Promise<Item[]> {
  const [rows, reviewRows] = await Promise.all([
    db
      .select(catalogSelection)
      .from(storeItems)
      .innerJoin(
        userProfiles,
        and(
          eq(storeItems.ownerUserId, userProfiles.userId),
          eq(userProfiles.accountType, "owner"),
          eq(storeItems.storeName, userProfiles.storeName),
        ),
      )
      .where(eq(storeItems.isActive, true))
      .orderBy(asc(storeItems.createdAt)),
    db
      .select({
        id: rentalReviews.id,
        requestId: rentalReviews.requestId,
        itemId: rentalReviews.itemId,
        reviewType: rentalReviews.reviewType,
        reviewerName: rentalReviews.reviewerName,
        rating: rentalReviews.rating,
        comment: rentalReviews.comment,
        createdAt: rentalReviews.createdAt,
      })
      .from(rentalReviews)
      .where(eq(rentalReviews.reviewType, "item"))
      .orderBy(desc(rentalReviews.createdAt)),
  ])

  const reviewsByItem = new Map<string, RentalReview[]>()
  for (const row of reviewRows) {
    const reviews = reviewsByItem.get(row.itemId) ?? []
    reviews.push(toRentalReview(row))
    reviewsByItem.set(row.itemId, reviews)
  }

  const today = getManilaToday()
  const stockByItem = await getStockBreakdownMap(rows.map((row) => row.id), today)

  return rows.map((row) =>
    toCatalogItem(
      row,
      reviewsByItem.get(row.id) ?? [],
      stockByItem.get(row.id) ?? buildStockBreakdown(row.inventoryCount, row.damagedCount, [], today),
    ),
  )
}

export async function getStoreCatalogItem(itemId: string) {
  const [row] = await db
    .select({ ...catalogSelection, ownerUserId: storeItems.ownerUserId })
    .from(storeItems)
    .innerJoin(
      userProfiles,
      and(
        eq(storeItems.ownerUserId, userProfiles.userId),
        eq(userProfiles.accountType, "owner"),
        eq(storeItems.storeName, userProfiles.storeName),
      ),
    )
    .where(and(eq(storeItems.id, itemId), eq(storeItems.isActive, true)))
    .limit(1)

  const reviewRows = await db
    .select({
      id: rentalReviews.id,
      requestId: rentalReviews.requestId,
      itemId: rentalReviews.itemId,
      reviewType: rentalReviews.reviewType,
      reviewerName: rentalReviews.reviewerName,
      rating: rentalReviews.rating,
      comment: rentalReviews.comment,
      createdAt: rentalReviews.createdAt,
    })
    .from(rentalReviews)
    .where(and(eq(rentalReviews.itemId, itemId), eq(rentalReviews.reviewType, "item")))
    .orderBy(desc(rentalReviews.createdAt))
  const reviews = reviewRows.map(toRentalReview)

  if (!row) return null

  const today = getManilaToday()
  const stockByItem = await getStockBreakdownMap([row.id], today)
  const stock = stockByItem.get(row.id) ?? buildStockBreakdown(row.inventoryCount, row.damagedCount, [], today)

  return {
    item: toCatalogItem(row, reviews, stock),
    ownerUserId: row.ownerUserId,
    isActive: row.isActive,
  }
}

export async function canOwnerManageStoreItem(ownerUserId: string, storeName: string, itemId: string) {
  const [ownedItem] = await db
    .select({ storeName: storeItems.storeName, isActive: storeItems.isActive })
    .from(storeItems)
    .where(and(eq(storeItems.id, itemId), eq(storeItems.ownerUserId, ownerUserId)))
    .limit(1)

  return Boolean(ownedItem && ownedItem.storeName === storeName && ownedItem.isActive)
}

export type SaveStoreItemResult =
  | { ok: true }
  | { ok: false; reason: "not_owner" | "not_found" | "inactive" }
  | { ok: false; reason: "reserved_stock"; requiredUnits: number }
  | { ok: false; reason: "damage_report_required" }

export function describeSaveStoreItemFailure(result: Exclude<SaveStoreItemResult, { ok: true }>, requestedUnits?: number) {
  switch (result.reason) {
    case "reserved_stock":
      return `You can't set stock that low: damaged units plus active rentals or reservations need ${result.requiredUnits} unit${result.requiredUnits === 1 ? "" : "s"} for the same dates. Keep at least ${result.requiredUnits}, or wait for those rentals to finish first.`
    case "damage_report_required":
      return "Use Report damage to record newly damaged units, with a damage description and confirmation. This field only lowers the damaged count after a repair."
    case "inactive":
      return "This listing was removed from your shop and can no longer be edited."
    case "not_owner":
      return "Only the owner of this shop can manage its dresses."
    case "not_found":
      return "This dress is not assigned to your store."
  }
}

export async function getOwnerCreatedStoreItem(ownerUserId: string, itemId: string): Promise<Item | null> {
  const [row] = await db
    .select(catalogSelection)
    .from(storeItems)
    .where(and(eq(storeItems.id, itemId), eq(storeItems.ownerUserId, ownerUserId)))
    .limit(1)
  if (!row) return null
  return toCatalogItem(row, [], buildStockBreakdown(row.inventoryCount, row.damagedCount, [], getManilaToday()))
}

export async function storeItemIdExists(itemId: string) {
  const [row] = await db.select({ id: storeItems.id }).from(storeItems).where(eq(storeItems.id, itemId)).limit(1)
  return Boolean(row)
}

export async function saveOwnerStoreItemChanges(
  ownerUserId: string,
  storeName: string,
  itemId: string,
  changes: OwnerStoreItemChanges,
): Promise<SaveStoreItemResult> {
  const result = await db.transaction(async (tx): Promise<SaveStoreItemResult> => {
    const [profile] = await tx
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerUserId))
      .for("update")
      .limit(1)

    if (profile?.accountType !== "owner" || profile.storeName !== storeName) return { ok: false, reason: "not_owner" }

    const [ownedItem] = await tx
      .select({
        storeName: storeItems.storeName,
        isActive: storeItems.isActive,
        inventoryCount: storeItems.inventoryCount,
        damagedCount: storeItems.damagedCount,
      })
      .from(storeItems)
      .where(and(eq(storeItems.id, itemId), eq(storeItems.ownerUserId, ownerUserId)))
      .for("update")
      .limit(1)

    if (!ownedItem || ownedItem.storeName !== storeName) return { ok: false, reason: "not_found" }
    if (!ownedItem.isActive) return { ok: false, reason: "inactive" }

    // New physical damage must go through the report-damage action so it carries a description,
    // an audit record, and the owner's explicit confirmation. This path may only lower the
    // damaged count when a unit is repaired and returns to rentable stock.
    if (typeof changes.damagedCount === "number" && changes.damagedCount > ownedItem.damagedCount) {
      return { ok: false, reason: "damage_report_required" }
    }

    const nextInventory = typeof changes.inventoryCount === "number" ? changes.inventoryCount : ownedItem.inventoryCount
    const nextDamaged = typeof changes.damagedCount === "number" ? changes.damagedCount : ownedItem.damagedCount
    const isRepair = typeof changes.damagedCount === "number" && nextDamaged < ownedItem.damagedCount
    const reducesInventory = nextInventory < ownedItem.inventoryCount

    if (typeof changes.inventoryCount === "number" || typeof changes.damagedCount === "number") {
      if (nextDamaged > nextInventory) {
        return { ok: false, reason: "reserved_stock", requiredUnits: nextDamaged }
      }

      // Ordinary stock reductions still have to cover damaged units plus active commitments.
      // A pure repair (lowering only the damaged count) returns a unit to rentable stock, so it
      // is accepted even while a shortage remains; existing reservations stay intact and the
      // conflict re-check recalculates the warning with the repaired availability.
      if (!isRepair || reducesInventory) {
        const today = getManilaToday()
        const commitments = await tx
          .select({
            status: rentalRequests.status,
            startDate: rentalRequests.startDate,
            endDate: rentalRequests.endDate,
          })
          .from(rentalRequests)
          .where(and(
            eq(rentalRequests.itemId, itemId),
            inArray(rentalRequests.status, ACTIVE_STOCK_STATUSES),
          ))
        const activePeriods = blockingPeriodsForItem(commitments, today, today)
          .filter((period) => period.endDate >= today)
        const requiredUnits = nextDamaged + maximumConcurrentRentals(activePeriods)
        if (requiredUnits > nextInventory) return { ok: false, reason: "reserved_stock", requiredUnits }
      }
    }

    const now = new Date()
    const [updatedItem] = await tx
      .update(storeItems)
      .set({ ...changes, updatedAt: now })
      .where(and(
        eq(storeItems.id, itemId),
        eq(storeItems.ownerUserId, ownerUserId),
        eq(storeItems.storeName, storeName),
        eq(storeItems.isActive, true),
      ))
      .returning({ id: storeItems.id })

    if (!updatedItem) return { ok: false, reason: "inactive" }

    if (isRepair) {
      const repairedUnits = ownedItem.damagedCount - nextDamaged
      await tx.insert(inventoryAdjustments).values({
        id: randomUUID(),
        itemId,
        ownerUserId,
        kind: "repair",
        previousDamagedCount: ownedItem.damagedCount,
        newDamagedCount: nextDamaged,
        previousInventoryCount: ownedItem.inventoryCount,
        newInventoryCount: nextInventory,
        reason: `Repaired ${repairedUnits} damaged ${unitLabel(repairedUnits)} and returned ${repairedUnits === 1 ? "it" : "them"} to rentable stock.`,
        reportedByUserId: ownerUserId,
        createdAt: now,
      })
    }

    return { ok: true }
  })

  if (result.ok && (typeof changes.inventoryCount === "number" || typeof changes.damagedCount === "number")) {
    await recheckInventoryConflicts([itemId])
  }
  return result
}

export type DeactivateStoreItemResult =
  | { ok: true }
  | { ok: false; reason: "not_owner" | "not_found" | "inactive" }
  | { ok: false; reason: "active_commitments"; commitmentCount: number; requestIds: string[] }

export function describeDeactivateStoreItemFailure(result: Exclude<DeactivateStoreItemResult, { ok: true }>) {
  switch (result.reason) {
    case "active_commitments":
      return describeListingRemovalBlock(result.commitmentCount)
    case "inactive":
      return "This listing is already removed or is not assigned to your store."
    case "not_owner":
      return "Only the owner of this shop can manage its dresses."
    case "not_found":
      return "This dress is not assigned to your store."
  }
}

/**
 * Archives a listing only when no rental transaction still depends on it. Pending, approved,
 * active, overdue, returned, and clearance transactions block removal and are preserved.
 */
export async function deactivateOwnerStoreItem(
  ownerUserId: string,
  storeName: string,
  itemId: string,
): Promise<DeactivateStoreItemResult> {
  return db.transaction(async (tx): Promise<DeactivateStoreItemResult> => {
    const [profile] = await tx
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerUserId))
      .for("update")
      .limit(1)

    if (profile?.accountType !== "owner" || profile.storeName !== storeName) {
      return { ok: false, reason: "not_owner" }
    }

    // Lock the listing first: new reservations also lock this row before inserting, so a
    // reservation and a removal cannot race into an inconsistent state.
    const [ownedItem] = await tx
      .select({ storeName: storeItems.storeName, isActive: storeItems.isActive })
      .from(storeItems)
      .where(and(eq(storeItems.id, itemId), eq(storeItems.ownerUserId, ownerUserId)))
      .for("update")
      .limit(1)

    if (!ownedItem || ownedItem.storeName !== storeName) return { ok: false, reason: "not_found" }
    if (!ownedItem.isActive) return { ok: false, reason: "inactive" }

    const unresolved = await tx
      .select({ id: rentalRequests.id })
      .from(rentalRequests)
      .where(and(
        eq(rentalRequests.itemId, itemId),
        inArray(rentalRequests.status, UNRESOLVED_LISTING_STATUSES),
      ))

    if (unresolved.length > 0) {
      return {
        ok: false,
        reason: "active_commitments",
        commitmentCount: unresolved.length,
        requestIds: unresolved.map((request) => request.id),
      }
    }

    const [removedItem] = await tx
      .update(storeItems)
      .set({ isActive: false, availability: "Unavailable", updatedAt: new Date() })
      .where(and(
        eq(storeItems.id, itemId),
        eq(storeItems.ownerUserId, ownerUserId),
        eq(storeItems.storeName, storeName),
        eq(storeItems.isActive, true),
      ))
      .returning({ id: storeItems.id })

    return removedItem ? { ok: true } : { ok: false, reason: "inactive" }
  })
}

function unitLabel(count: number) {
  return count === 1 ? "unit" : "units"
}

function describeDamageCapacityFailure(input: {
  itemName: string
  availableUnits: number
  heldUnits: number
  damagedCount: number
  requestedUnits: number
}) {
  const blockedReasons: string[] = []
  if (input.heldUnits > 0) {
    blockedReasons.push(
      `${input.heldUnits} ${unitLabel(input.heldUnits)} ${input.heldUnits === 1 ? "is" : "are"} currently out with a renter or awaiting inspection`,
    )
  }
  if (input.damagedCount > 0) {
    blockedReasons.push(
      `${input.damagedCount} ${unitLabel(input.damagedCount)} ${input.damagedCount === 1 ? "is" : "are"} already recorded as damaged`,
    )
  }
  return `${input.itemName} has only ${input.availableUnits} rentable ${unitLabel(input.availableUnits)} in the shop right now, so ${input.requestedUnits} cannot be reported as newly damaged.${blockedReasons.length > 0 ? ` ${blockedReasons.join(", and ")}.` : ""}`
}

export type StoreItemDamagePreviewResult =
  | { ok: true; preview: DamageReportPreview }
  | { ok: false; error: string }

export async function previewStoreItemDamage(
  ownerUserId: string,
  storeName: string,
  itemId: string,
  unitsInput: number,
): Promise<StoreItemDamagePreviewResult> {
  const [profile] = await db
    .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
    .from(userProfiles)
    .where(eq(userProfiles.userId, ownerUserId))
    .limit(1)
  if (profile?.accountType !== "owner" || profile.storeName !== storeName) {
    return { ok: false, error: "Only the owner of this shop can manage its dresses." }
  }

  const [item] = await db
    .select({
      id: storeItems.id,
      name: storeItems.name,
      storeName: storeItems.storeName,
      isActive: storeItems.isActive,
      inventoryCount: storeItems.inventoryCount,
      damagedCount: storeItems.damagedCount,
    })
    .from(storeItems)
    .where(and(eq(storeItems.id, itemId), eq(storeItems.ownerUserId, ownerUserId)))
    .limit(1)
  if (!item || item.storeName !== storeName) return { ok: false, error: "This dress is not assigned to your store." }
  if (!item.isActive) return { ok: false, error: "This listing was removed from your shop and can no longer be edited." }
  if (!Number.isInteger(unitsInput) || unitsInput < 1 || unitsInput > 1_000) {
    return { ok: false, error: "Choose between 1 and 1,000 damaged units to report." }
  }

  const [heldUnits, reservations] = await Promise.all([
    db
      .select({
        status: rentalRequests.status,
        startDate: rentalRequests.startDate,
        endDate: rentalRequests.endDate,
      })
      .from(rentalRequests)
      .where(and(
        eq(rentalRequests.itemId, itemId),
        inArray(rentalRequests.status, HELD_UNIT_STATUSES),
      )),
    db
      .select({
        id: rentalRequests.id,
        customerName: rentalRequests.customerName,
        status: rentalRequests.status,
        startDate: rentalRequests.startDate,
        endDate: rentalRequests.endDate,
      })
      .from(rentalRequests)
      .where(and(
        eq(rentalRequests.itemId, itemId),
        inArray(rentalRequests.status, RESERVATION_CONFLICT_STATUSES),
      ))
      .orderBy(asc(rentalRequests.startDate), asc(rentalRequests.id)),
  ])

  const availableBefore = getAvailableRentableUnits({
    inventoryCount: item.inventoryCount,
    damagedCount: item.damagedCount,
    heldUnits: countHeldUnits(heldUnits),
  })
  if (unitsInput > availableBefore) {
    return {
      ok: false,
      error: describeDamageCapacityFailure({
        itemName: item.name,
        availableUnits: availableBefore,
        heldUnits: heldUnits.length,
        damagedCount: item.damagedCount,
        requestedUnits: unitsInput,
      }),
    }
  }

  const availableAfter = availableBefore - unitsInput
  const unfulfillable = findUnfulfillableReservationsForInventory({
    inventoryCount: item.inventoryCount,
    damagedCount: item.damagedCount + unitsInput,
    heldCommitments: heldUnits.map((unit) => ({
      status: unit.status,
      startDate: unit.startDate,
      endDate: unit.endDate,
    })),
    reservations,
    today: getManilaToday(),
  })
  const reservationById = new Map(reservations.map((reservation) => [reservation.id, reservation]))

  return {
    ok: true,
    preview: {
      itemName: item.name,
      inventoryCount: item.inventoryCount,
      currentDamaged: item.damagedCount,
      newDamaged: item.damagedCount + unitsInput,
      availableBefore,
      availableAfter,
      affectedReservations: unfulfillable.map((reservation) => {
        const source = reservationById.get(reservation.id)
        return {
          id: reservation.id,
          customerName: source?.customerName ?? "Customer",
          startDate: reservation.startDate,
          endDate: reservation.endDate,
          status: reservation.status,
          requiredUnits: reservation.peakConcurrentReservations,
        }
      }),
    },
  }
}

export type StoreItemDamageReportInput = {
  itemId: string
  units: number
  reason: string
  clientRequestId?: string | null
  confirmed?: boolean
}

export type StoreItemDamageReportResult =
  | { ok: true; alreadyRecorded: boolean; damagedBefore: number; damagedAfter: number }
  | { ok: false; error: string }

/**
 * Records a genuine physical-condition change: newly discovered damage. Unlike ordinary stock
 * edits, this action is allowed to reduce rentable availability below existing commitments,
 * because a damaged dress must not be reported as rentable. Existing reservations are preserved
 * and the shared conflict re-check warns the owner about any resulting shortage.
 */
export async function reportStoreItemDamage(
  ownerUserId: string,
  storeName: string,
  input: StoreItemDamageReportInput,
): Promise<StoreItemDamageReportResult> {
  const adjustmentId = input.clientRequestId || randomUUID()
  const reason = typeof input.reason === "string" ? input.reason.trim() : ""

  if (!input.itemId || input.itemId.length > 120) return { ok: false, error: "Choose a valid dress to update." }
  if (input.confirmed !== true) return { ok: false, error: "Confirm the damage report before saving it." }
  if (!Number.isInteger(input.units) || input.units < 1 || input.units > 1_000) {
    return { ok: false, error: "Choose between 1 and 1,000 damaged units to report." }
  }
  if (reason.length < 2 || reason.length > 500) {
    return { ok: false, error: "Describe the damage in 2 to 500 characters." }
  }

  const result = await db.transaction(async (tx): Promise<StoreItemDamageReportResult> => {
    const [profile] = await tx
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerUserId))
      .for("update")
      .limit(1)
    if (profile?.accountType !== "owner" || profile.storeName !== storeName) {
      return { ok: false, error: "Only the owner of this shop can manage its dresses." }
    }

    const [item] = await tx
      .select({
        id: storeItems.id,
        name: storeItems.name,
        ownerUserId: storeItems.ownerUserId,
        storeName: storeItems.storeName,
        isActive: storeItems.isActive,
        inventoryCount: storeItems.inventoryCount,
        damagedCount: storeItems.damagedCount,
      })
      .from(storeItems)
      .where(and(eq(storeItems.id, input.itemId), eq(storeItems.ownerUserId, ownerUserId)))
      .for("update")
      .limit(1)
    if (!item || item.storeName !== storeName) return { ok: false, error: "This dress is not assigned to your store." }
    if (!item.isActive) return { ok: false, error: "This listing was removed from your shop and can no longer be edited." }

    // Duplicate submissions (double-click, retry) reuse the client request ID and return the
    // already-recorded adjustment instead of subtracting another unit.
    const [existingAdjustment] = await tx
      .select({
        id: inventoryAdjustments.id,
        itemId: inventoryAdjustments.itemId,
        ownerUserId: inventoryAdjustments.ownerUserId,
        kind: inventoryAdjustments.kind,
        previousDamagedCount: inventoryAdjustments.previousDamagedCount,
        newDamagedCount: inventoryAdjustments.newDamagedCount,
      })
      .from(inventoryAdjustments)
      .where(eq(inventoryAdjustments.id, adjustmentId))
      .limit(1)
    if (existingAdjustment) {
      if (
        existingAdjustment.itemId !== item.id
        || existingAdjustment.ownerUserId !== ownerUserId
        || existingAdjustment.kind !== "damage_report"
      ) {
        return { ok: false, error: "Reload the page and submit the damage report again." }
      }
      return {
        ok: true,
        alreadyRecorded: true,
        damagedBefore: existingAdjustment.previousDamagedCount,
        damagedAfter: existingAdjustment.newDamagedCount,
      }
    }

    const heldRows = await tx
      .select({ status: rentalRequests.status })
      .from(rentalRequests)
      .where(and(
        eq(rentalRequests.itemId, item.id),
        inArray(rentalRequests.status, HELD_UNIT_STATUSES),
      ))
    const availableBefore = getAvailableRentableUnits({
      inventoryCount: item.inventoryCount,
      damagedCount: item.damagedCount,
      heldUnits: countHeldUnits(heldRows),
    })
    if (input.units > availableBefore) {
      return {
        ok: false,
        error: describeDamageCapacityFailure({
          itemName: item.name,
          availableUnits: availableBefore,
          heldUnits: heldRows.length,
          damagedCount: item.damagedCount,
          requestedUnits: input.units,
        }),
      }
    }

    const newDamagedCount = item.damagedCount + input.units
    if (newDamagedCount > item.inventoryCount) {
      return { ok: false, error: `Damaged units cannot exceed the ${item.inventoryCount} total units in stock.` }
    }

    const now = new Date()
    const [updatedItem] = await tx
      .update(storeItems)
      .set({ damagedCount: newDamagedCount, updatedAt: now })
      .where(and(
        eq(storeItems.id, item.id),
        eq(storeItems.ownerUserId, ownerUserId),
        eq(storeItems.storeName, storeName),
        eq(storeItems.isActive, true),
      ))
      .returning({ id: storeItems.id })
    if (!updatedItem) return { ok: false, error: "This listing was removed from your shop and can no longer be edited." }

    await tx.insert(inventoryAdjustments).values({
      id: adjustmentId,
      itemId: item.id,
      ownerUserId,
      kind: "damage_report",
      previousDamagedCount: item.damagedCount,
      newDamagedCount,
      previousInventoryCount: item.inventoryCount,
      newInventoryCount: item.inventoryCount,
      reason,
      reportedByUserId: ownerUserId,
      createdAt: now,
    })

    return {
      ok: true,
      alreadyRecorded: false,
      damagedBefore: item.damagedCount,
      damagedAfter: newDamagedCount,
    }
  })

  if (result.ok && !result.alreadyRecorded) {
    await recheckInventoryConflicts([input.itemId])
  }
  return result
}
