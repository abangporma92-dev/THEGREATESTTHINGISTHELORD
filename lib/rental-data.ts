import "server-only"

import { and, asc, desc, eq, gte, inArray, isNull, lte, lt, or, sql } from "drizzle-orm"
import { db } from "@/lib/db"
import {
  notifications,
  rentalMessages,
  rentalRequests,
  rentalReviews,
  rentalStatusHistory,
} from "@/lib/db/schema"
import type { RentalMessage, RentalOverview, RentalStatus, RentalStatusEvent, ShopRatingSummary } from "@/lib/abang"
import { addCalendarDays, getManilaToday } from "@/lib/rental-availability"
import { getReturnDeadline } from "@/lib/rental-lifecycle"

function formatCalendarDate(date: string) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${date}T12:00:00.000Z`))
}

async function syncOverdueRentals(today: string) {
  const now = new Date()
  const overdueRequests = await db
    .update(rentalRequests)
    .set({ status: "Overdue", overdueRecordedAt: now })
    .where(and(eq(rentalRequests.status, "Ongoing"), lt(rentalRequests.returnDeadline, now)))
    .returning({
      id: rentalRequests.id,
      renterUserId: rentalRequests.renterUserId,
      ownerUserId: rentalRequests.ownerUserId,
      itemId: rentalRequests.itemId,
      itemName: rentalRequests.itemName,
      storeName: rentalRequests.storeName,
      customerName: rentalRequests.customerName,
      endDate: rentalRequests.endDate,
    })

  for (const request of overdueRequests) {
    const dueLabel = formatCalendarDate(request.endDate)
    await db.insert(rentalStatusHistory).values({
      id: `overdue:${request.id}`,
      requestId: request.id,
      fromStatus: "Ongoing",
      toStatus: "Overdue",
      changedByRole: "system",
      note: `Return deadline ${dueLabel} (11:59 PM Manila) passed.`,
      createdAt: now,
    }).onConflictDoNothing()

    await db.insert(notifications).values([
      {
        id: `overdue:${request.id}:${request.renterUserId}`,
        userId: request.renterUserId,
        type: "rental_due" as const,
        title: "Rental overdue",
        message: `${request.itemName} was due back on ${dueLabel}. Please coordinate with ${request.storeName} to return it.`,
        relatedRequestId: request.id,
      },
      {
        id: `overdue:${request.id}:${request.ownerUserId}`,
        userId: request.ownerUserId,
        type: "rental_due" as const,
        title: "Rental overdue",
        message: `${request.itemName} from ${request.customerName} passed its ${dueLabel} return deadline. The unit stays unavailable until returned.`,
        relatedRequestId: request.id,
      },
    ]).onConflictDoNothing()

    const conflictingReservations = await db
      .select({
        id: rentalRequests.id,
        startDate: rentalRequests.startDate,
        endDate: rentalRequests.endDate,
      })
      .from(rentalRequests)
      .where(
        and(
          eq(rentalRequests.itemId, request.itemId),
          inArray(rentalRequests.status, ["Approved", "Ready for Pickup"]),
          gte(rentalRequests.endDate, today),
        ),
      )

    const conflictNotifications = conflictingReservations
      .filter((reservation) => reservation.id !== request.id)
      .map((reservation) => ({
        id: `overdue-conflict:${request.id}:${reservation.id}`,
        userId: request.ownerUserId,
        type: "rental_status" as const,
        title: "Overdue rental conflicts with an upcoming reservation",
        message: `${request.itemName} is still out with ${request.customerName} (due ${dueLabel}) and overlaps the reservation for ${formatCalendarDate(reservation.startDate)}–${formatCalendarDate(reservation.endDate)}. Resolve the conflict before pickup.`,
        relatedRequestId: request.id,
      }))
    if (conflictNotifications.length > 0) {
      await db.insert(notifications).values(conflictNotifications).onConflictDoNothing()
    }
  }
}

async function ensureUpcomingReturnNotifications(today: string) {
  const dueThrough = addCalendarDays(today, 2)
  const dueRequests = await db
    .select({
      id: rentalRequests.id,
      renterUserId: rentalRequests.renterUserId,
      ownerUserId: rentalRequests.ownerUserId,
      itemName: rentalRequests.itemName,
      customerName: rentalRequests.customerName,
      endDate: rentalRequests.endDate,
    })
    .from(rentalRequests)
    .where(
      and(
        eq(rentalRequests.status, "Ongoing"),
        gte(rentalRequests.endDate, today),
        lte(rentalRequests.endDate, dueThrough),
      ),
    )

  if (dueRequests.length === 0) return

  const dueNotifications = dueRequests.flatMap((request) => [
    {
      id: `rental-due:${request.id}:${request.renterUserId}:${request.endDate}`,
      userId: request.renterUserId,
      type: "rental_due" as const,
      title: "Return deadline approaching",
      message: `${request.itemName} is due back on ${formatCalendarDate(request.endDate)} by 11:59 PM Manila time.`,
      relatedRequestId: request.id,
    },
    {
      id: `rental-due:${request.id}:${request.ownerUserId}:${request.endDate}`,
      userId: request.ownerUserId,
      type: "rental_due" as const,
      title: "Return deadline approaching",
      message: `${request.itemName} from ${request.customerName} is due back on ${formatCalendarDate(request.endDate)} by 11:59 PM Manila time.`,
      relatedRequestId: request.id,
    },
  ])

  await db.insert(notifications).values(dueNotifications).onConflictDoNothing()
}

async function syncRentalLifecycle(createDueNotifications: boolean) {
  const today = getManilaToday()
  await syncOverdueRentals(today)
  if (createDueNotifications) await ensureUpcomingReturnNotifications(today)
  return today
}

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

      // Overdue units can block an upcoming reservation for the same item. Alert the owner in the UI.
      const conflicting = request.ownerUserId === userId && request.status === "Overdue"
        ? rows.find((candidate) =>
            candidate.id !== request.id
            && candidate.itemId === request.itemId
            && (candidate.status === "Approved" || candidate.status === "Ready for Pickup")
            && candidate.endDate >= today,
          )
        : undefined

      return {
        id: request.id,
        itemId: request.itemId,
        itemName: request.itemName,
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
