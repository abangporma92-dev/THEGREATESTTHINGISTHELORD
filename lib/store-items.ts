import "server-only"

import { and, asc, desc, eq, inArray } from "drizzle-orm"
import { type Availability, type Item, type ItemStockBreakdown, type RentalReview } from "@/lib/abang"
import { db } from "@/lib/db"
import { getListingImageSrc } from "@/lib/listing-images"
import { DATE_RANGE_COMMITMENT_STATUSES, INSPECTION_STATUSES, PHYSICALLY_OUT_STATUSES } from "@/lib/rental-lifecycle"
import { blockingPeriodsForItem, getManilaToday, maximumConcurrentRentals } from "@/lib/rental-availability"
import { rentalRequests, rentalReviews, storeItems, userProfiles } from "@/lib/db/schema"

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
  requests: Array<{ status: string; startDate: string; endDate: string }>,
  today: string,
): ItemStockBreakdown {
  const rentedOut = requests.filter((request) => (PHYSICALLY_OUT_STATUSES as readonly string[]).includes(request.status)).length
  const overdue = requests.filter((request) => request.status === "Overdue").length
  const inInspection = requests.filter((request) => (INSPECTION_STATUSES as readonly string[]).includes(request.status)).length
  const damaged = Math.min(damagedCount, inventoryCount)
  const availableNow = Math.max(0, inventoryCount - damaged - rentedOut - inInspection)
  const upcomingCommitments = requests
    .filter((request) => (DATE_RANGE_COMMITMENT_STATUSES as readonly string[]).includes(request.status) && request.endDate >= today)
    .map((request) => ({ startDate: request.startDate, endDate: request.endDate }))
  const reservedUpcoming = Math.min(inventoryCount, maximumConcurrentRentals(upcomingCommitments))

  return { total: inventoryCount, availableNow, reservedUpcoming, rentedOut, overdue, inInspection, damaged }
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

export function describeSaveStoreItemFailure(result: Exclude<SaveStoreItemResult, { ok: true }>, requestedUnits?: number) {
  switch (result.reason) {
    case "reserved_stock":
      return `You can't set stock that low: damaged units plus active rentals or reservations need ${result.requiredUnits} unit${result.requiredUnits === 1 ? "" : "s"} for the same dates. Keep at least ${result.requiredUnits}, or wait for those rentals to finish first.`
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
  return db.transaction(async (tx): Promise<SaveStoreItemResult> => {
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

    if (typeof changes.inventoryCount === "number" || typeof changes.damagedCount === "number") {
      const nextInventory = typeof changes.inventoryCount === "number" ? changes.inventoryCount : ownedItem.inventoryCount
      const nextDamaged = typeof changes.damagedCount === "number" ? changes.damagedCount : ownedItem.damagedCount
      if (nextDamaged > nextInventory) {
        return { ok: false, reason: "reserved_stock", requiredUnits: nextDamaged }
      }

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

    const [updatedItem] = await tx
      .update(storeItems)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(
        eq(storeItems.id, itemId),
        eq(storeItems.ownerUserId, ownerUserId),
        eq(storeItems.storeName, storeName),
        eq(storeItems.isActive, true),
      ))
      .returning({ id: storeItems.id })

    return updatedItem ? { ok: true } : { ok: false, reason: "inactive" }
  })
}

export async function deactivateOwnerStoreItem(ownerUserId: string, storeName: string, itemId: string) {
  return db.transaction(async (tx) => {
    const [profile] = await tx
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerUserId))
      .for("update")
      .limit(1)

    if (profile?.accountType !== "owner" || profile.storeName !== storeName) return false

    const [ownedItem] = await tx
      .select({ storeName: storeItems.storeName, isActive: storeItems.isActive })
      .from(storeItems)
      .where(and(eq(storeItems.id, itemId), eq(storeItems.ownerUserId, ownerUserId)))
      .for("update")
      .limit(1)

    if (!ownedItem || ownedItem.storeName !== storeName || !ownedItem.isActive) return false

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

    return Boolean(removedItem)
  })
}
