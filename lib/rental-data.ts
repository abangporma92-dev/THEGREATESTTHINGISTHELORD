import "server-only"

import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm"
import { db } from "@/lib/db"
import {
  dressUnits,
  notifications,
  rentalMessages,
  rentalRequests,
  rentalReviews,
  rentalStatusHistory,
  storeItems,
} from "@/lib/db/schema"
import type { RentalMessage, RentalOverview, RentalStatus, RentalStatusEvent, ShopRatingSummary } from "@/lib/abang"
import {
  RESERVATION_CONFLICT_STATUSES,
  findUnfulfillableReservationsForInventory,
} from "@/lib/rental-availability"
import {
  HELD_UNIT_STATUSES,
  describePickupInventoryBlock,
  describePickupScheduleBlock,
  getReturnDeadline,
  isEarlyReturn,
} from "@/lib/rental-lifecycle"
import { getOwnedPickupUnitChoices } from "@/lib/dress-units"
import { syncRentalLifecycle } from "@/lib/rental-sync"

export async function getOwnerShopRating(ownerUserId: string): Promise<ShopRatingSummary> {
  const [summary] = await db
    .select({
      average: sql<number>`COALESCE(AVG(${rentalReviews.rating}), 0)`,
      count: sql<number>`COUNT(*)`,
    })
    .from(rentalReviews)
    .innerJoin(rentalRequests, eq(rentalReviews.requestId, rentalRequests.id))
    .where(
      and(
        eq(rentalRequests.ownerUserId, ownerUserId),
        eq(rentalRequests.status, "Completed"),
        eq(rentalReviews.reviewType, "item"),
      ),
    )

  return {
    average: Number(summary?.average ?? 0),
    count: Number(summary?.count ?? 0),
  }
}

export async function getRentalOverviewForUser(
  userId: string,
  {
    createDueNotifications = true,
    includeShopRating = false,
  }: { createDueNotifications?: boolean; includeShopRating?: boolean } = {},
): Promise<RentalOverview> {
  const today = await syncRentalLifecycle(createDueNotifications)

  const [rows, shopRating] = await Promise.all([
    db
      .select()
      .from(rentalRequests)
      .where(
        or(
          eq(rentalRequests.renterUserId, userId),
          and(
            eq(rentalRequests.ownerUserId, userId),
            isNull(rentalRequests.ownerDeletedAt),
          ),
        ),
      )
      .orderBy(desc(rentalRequests.createdAt)),
    includeShopRating ? getOwnerShopRating(userId) : Promise.resolve(undefined),
  ])

  const ownerItemIds = Array.from(new Set(
    rows.filter((request) => request.ownerUserId === userId).map((request) => request.itemId),
  ))
  const [ownerUnits, assignedCodes] = await Promise.all([
    getOwnedPickupUnitChoices(userId, ownerItemIds),
    rows.some(r => r.unitId)
      ? db.select({ id: dressUnits.id, code: dressUnits.code }).from(dressUnits).where(inArray(dressUnits.id, rows.flatMap(r => r.unitId ? [r.unitId] : [])))
      : Promise.resolve([]),
  ])
  const unitCodes = new Map(assignedCodes.map(u => [u.id, u.code]))
  const ownerStockRows = ownerItemIds.length === 0
    ? []
    : await db
        .select({ id: storeItems.id, inventoryCount: storeItems.inventoryCount, damagedCount: storeItems.damagedCount })
        .from(storeItems)
        .where(inArray(storeItems.id, ownerItemIds))
  const ownerStockByItem = new Map(ownerStockRows.map((row) => [row.id, row]))

  type OwnerItemContext = {
    stock: (typeof ownerStockRows)[number] | undefined
    requests: typeof rows
    unfulfillable: ReturnType<typeof findUnfulfillableReservationsForInventory>
  }
  const ownerItemRequests = new Map<string, typeof rows>()
  for (const request of rows) {
    if (request.ownerUserId !== userId) continue
    const list = ownerItemRequests.get(request.itemId) ?? []
    list.push(request)
    ownerItemRequests.set(request.itemId, list)
  }
  const ownerItemContexts = new Map<string, OwnerItemContext>()
  for (const [itemId, itemRequests] of ownerItemRequests) {
    const stock = ownerStockByItem.get(itemId)
    const heldCommitments = itemRequests
      .filter((candidate) => (HELD_UNIT_STATUSES as readonly string[]).includes(candidate.status))
      .map((candidate) => ({
        status: candidate.status,
        startDate: candidate.startDate,
        endDate: candidate.endDate,
      }))
    const reservations = itemRequests
      .filter((candidate) => (RESERVATION_CONFLICT_STATUSES as readonly string[]).includes(candidate.status))
      .map((candidate) => ({
        id: candidate.id,
        status: candidate.status,
        startDate: candidate.startDate,
        endDate: candidate.endDate,
      }))
    const unfulfillable = stock
      ? findUnfulfillableReservationsForInventory({
          inventoryCount: stock.inventoryCount,
          damagedCount: stock.damagedCount,
          heldCommitments,
          reservations,
          today,
        })
      : []
    ownerItemContexts.set(itemId, { stock, requests: itemRequests, unfulfillable })
  }

  const requestIds = rows.map((request) => request.id)
  const renterUserIds = Array.from(new Set(
    rows
      .filter((request) => request.ownerUserId === userId)
      .map((request) => request.renterUserId),
  ))

  const [messageRows, reviewRows, renterRatingRows, historyRows] = await Promise.all([
    requestIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            id: rentalMessages.id,
            requestId: rentalMessages.requestId,
            senderUserId: rentalMessages.senderUserId,
            senderName: rentalMessages.senderName,
            senderRole: rentalMessages.senderRole,
            body: rentalMessages.body,
            createdAt: rentalMessages.createdAt,
          })
          .from(rentalMessages)
          .innerJoin(rentalRequests, eq(rentalMessages.requestId, rentalRequests.id))
          .where(
            and(
              inArray(rentalMessages.requestId, requestIds),
              or(
                eq(rentalRequests.renterUserId, userId),
                eq(rentalRequests.ownerUserId, userId),
              ),
            ),
          )
          .orderBy(asc(rentalMessages.createdAt)),
    requestIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            id: rentalReviews.id,
            requestId: rentalReviews.requestId,
            itemId: rentalReviews.itemId,
            itemName: rentalRequests.itemName,
            storeName: rentalRequests.storeName,
            reviewerUserId: rentalReviews.reviewerUserId,
            reviewerName: rentalReviews.reviewerName,
            targetUserId: rentalReviews.targetUserId,
            reviewType: rentalReviews.reviewType,
            rating: rentalReviews.rating,
            comment: rentalReviews.comment,
            createdAt: rentalReviews.createdAt,
          })
          .from(rentalReviews)
          .innerJoin(rentalRequests, eq(rentalReviews.requestId, rentalRequests.id))
          .where(inArray(rentalReviews.requestId, requestIds))
          .orderBy(desc(rentalReviews.createdAt)),
    renterUserIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            targetUserId: rentalReviews.targetUserId,
            rating: rentalReviews.rating,
          })
          .from(rentalReviews)
          .where(
            and(
              inArray(rentalReviews.targetUserId, renterUserIds),
              eq(rentalReviews.reviewType, "renter"),
            ),
          ),
    requestIds.length === 0
      ? Promise.resolve([])
      : db
          .select()
          .from(rentalStatusHistory)
          .where(inArray(rentalStatusHistory.requestId, requestIds))
          .orderBy(asc(rentalStatusHistory.createdAt)),
  ])

  const reviewsByRequest = new Map<string, typeof reviewRows>()
  for (const review of reviewRows) {
    const reviews = reviewsByRequest.get(review.requestId) ?? []
    reviews.push(review)
    reviewsByRequest.set(review.requestId, reviews)
  }

  const ratingsByRenter = new Map<string, { total: number; count: number }>()
  for (const review of renterRatingRows) {
    if (!review.targetUserId) continue
    const summary = ratingsByRenter.get(review.targetUserId) ?? { total: 0, count: 0 }
    summary.total += review.rating
    summary.count += 1
    ratingsByRenter.set(review.targetUserId, summary)
  }

  const messagesByRequest = new Map<string, RentalMessage[]>()
  for (const message of messageRows) {
    const messages = messagesByRequest.get(message.requestId) ?? []
    messages.push({
      id: message.id,
      sender: message.senderRole,
      senderName: message.senderName,
      text: message.body,
      sentAt: message.createdAt.toISOString(),
    })
    messagesByRequest.set(message.requestId, messages)
  }

  const historyByRequest = new Map<string, RentalStatusEvent[]>()
  for (const event of historyRows) {
    const events = historyByRequest.get(event.requestId) ?? []
    events.push({
      id: event.id,
      fromStatus: (event.fromStatus as RentalStatus | null) ?? null,
      toStatus: event.toStatus as RentalStatus,
      changedByRole: event.changedByRole,
      note: event.note ?? "",
      createdAt: event.createdAt.toISOString(),
    })
    historyByRequest.set(event.requestId, events)
  }

  const notificationRows = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        sql`${notifications.type} <> ${"score_update"}`,
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(50)

  return {
    requests: rows.map((request) => {
      const renterRating = request.ownerUserId === userId
        ? ratingsByRenter.get(request.renterUserId)
        : undefined

      // The remaining rentable units are compared with overlapping approved / ready
      // reservations per item, so overdue units, damage, and other stock changes surface
      // consistently on the owner's rental management screen.
      const ownerContext = request.ownerUserId === userId ? ownerItemContexts.get(request.itemId) : undefined
      const inventoryConflictEntry = ownerContext?.unfulfillable.find((candidate) => candidate.id === request.id)
      const conflicting = request.ownerUserId === userId && request.status === "Overdue"
        ? ownerContext?.unfulfillable[0]
        : undefined
      const legacyHeld = ownerContext?.requests.some(r => (HELD_UNIT_STATUSES as readonly string[]).includes(r.status) && !r.unitId)
      const physicalChoices = ownerUnits.filter(u => u.itemId === request.itemId && u.status === "available").map(({ id, code }) => ({ id, code }))
      const basicPickupBlockedReason = request.ownerUserId === userId && request.status === "Ready for Pickup" && ownerContext?.stock
        ? describePickupInventoryBlock({
            itemName: request.itemName,
            inventoryCount: ownerContext.stock.inventoryCount,
            damagedCount: ownerContext.stock.damagedCount,
            otherUnits: ownerContext.requests.filter((candidate) => candidate.id !== request.id),
          })
        : null
      const pickupBlockedReason = request.status === "Ready for Pickup" && ownerContext
        ? basicPickupBlockedReason ?? (legacyHeld ? "Reconcile older active rentals in Inventory before confirming pickup." : !physicalChoices.length ? "No available physical dress. Check Inventory." : null)
        : basicPickupBlockedReason
      const pickupScheduleReason = request.ownerUserId === userId && request.status === "Ready for Pickup"
        ? describePickupScheduleBlock({ startDate: request.startDate, endDate: request.endDate, today })
        : null

      return {
        id: request.id,
        itemId: request.itemId,
        itemName: request.itemName,
        unitCode: request.unitId ? unitCodes.get(request.unitId) ?? null : null,
        cleaningRequired: request.cleaningRequired,
        pickupUnits: request.ownerUserId === userId && request.status === "Ready for Pickup" && !legacyHeld ? physicalChoices : [],
        needsUnitReconciliation: request.ownerUserId === userId && (HELD_UNIT_STATUSES as readonly string[]).includes(request.status) && !request.unitId,
        store: request.storeName,
        customerName: request.customerName,
        startDate: request.startDate,
        endDate: request.endDate,
        status: request.status,
        returnDeadline: (request.returnDeadline ?? getReturnDeadline(request.endDate)).toISOString(),
        approvedAt: request.approvedAt?.toISOString() ?? null,
        readyForPickupAt: request.readyForPickupAt?.toISOString() ?? null,
        pickedUpAt: request.pickedUpAt?.toISOString() ?? null,
        returnedAt: request.returnedAt?.toISOString() ?? null,
        inspectedAt: request.inspectedAt?.toISOString() ?? null,
        clearedAt: request.clearedAt?.toISOString() ?? null,
        completedAt: request.completedAt?.toISOString() ?? null,
        cancelledAt: request.cancelledAt?.toISOString() ?? null,
        cancelledByRole: request.cancelledByRole ?? null,
        cancellationReason: request.cancellationReason ?? "",
        returnCondition: request.returnCondition ?? null,
        componentsComplete: request.componentsComplete ?? null,
        missingComponents: request.missingComponents ?? "",
        damageDescription: request.damageDescription ?? "",
        inspectionNotes: request.inspectionNotes ?? "",
        rentableAfterInspection: request.rentableAfterInspection ?? null,
        scheduleConflict: conflicting
          ? `${conflicting.startDate} to ${conflicting.endDate} (${conflicting.status})`
          : null,
        pickupBlockedReason,
        pickupScheduleReason,
        inventoryConflict: inventoryConflictEntry && ownerContext
          ? { requiredUnits: inventoryConflictEntry.peakConcurrentReservations, availableUnits: inventoryConflictEntry.availableUnits }
          : null,
        returnedEarly: request.returnedAt ? isEarlyReturn(request.returnedAt, request.endDate) : false,
        history: historyByRequest.get(request.id) ?? [],
        ownerArchived: request.ownerUserId === userId && request.ownerArchivedAt !== null,
        chatArchived: request.renterUserId === userId && request.renterChatArchivedAt !== null,
        renterRatingAverage: renterRating ? renterRating.total / renterRating.count : 0,
        renterRatingCount: renterRating?.count ?? 0,
        itemReviewSubmitted: (reviewsByRequest.get(request.id) ?? []).some((review) => review.reviewType === "item"),
        renterReviewSubmitted: (reviewsByRequest.get(request.id) ?? []).some((review) => review.reviewType === "renter"),
        messages: messagesByRequest.get(request.id) ?? [],
      }
    }),
    notifications: notificationRows.map((notification) => ({
      id: notification.id,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      relatedRequestId: notification.relatedRequestId ?? undefined,
      read: notification.read,
      createdAt: notification.createdAt.toISOString(),
    })),
    receivedReviews: reviewRows
      .filter((review) => review.targetUserId === userId && review.reviewType === "renter")
      .map((review) => ({
        id: review.id,
        requestId: review.requestId,
        itemId: review.itemId,
        itemName: review.itemName,
        storeName: review.storeName,
        reviewType: review.reviewType,
        reviewerName: review.reviewerName,
        rating: review.rating,
        comment: review.comment,
        createdAt: review.createdAt.toISOString(),
      })),
    ...(shopRating ? { shopRating } : {}),
  }
}
