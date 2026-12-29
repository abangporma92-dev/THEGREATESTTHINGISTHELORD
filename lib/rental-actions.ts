"use server"

import { randomUUID } from "node:crypto"
import { and, eq, inArray, or } from "drizzle-orm"
import { auth } from "@/lib/auth/server"
import { db } from "@/lib/db"
import { getRentalOverviewForUser } from "@/lib/rental-data"
import { getStoreCatalogItem } from "@/lib/store-items"
import {
  getItemAvailability,
  type RentalActorRole,
  type RentalMessage,
  type RentalRequest,
  type RentalStatus,
  type ReturnCondition,
} from "@/lib/abang"
import { getManilaToday, requiredUnitsForBooking, type ItemCommitment } from "@/lib/rental-availability"
import {
  DATE_RANGE_COMMITMENT_STATUSES,
  HELD_UNIT_STATUSES,
  INSPECTION_STATUSES,
  PHYSICALLY_OUT_STATUSES,
  RETURN_CONDITION_LABELS,
  RETURN_CONDITIONS,
  canRenterCancel,
  canTransitionRentalStatus,
  describePickupInventoryBlock,
  getReturnDeadline,
  isMessagingOpen,
} from "@/lib/rental-lifecycle"
import {
  notifications,
  rentalMessages,
  rentalRequests,
  rentalReviews,
  rentalStatusHistory,
  storeItems,
  userProfiles,
} from "@/lib/db/schema"

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type ActionResult = { success: true; overview: Awaited<ReturnType<typeof getRentalOverviewForUser>> } | { success: false; error: string }

const ACTIVE_ITEM_STATUSES = [
  ...DATE_RANGE_COMMITMENT_STATUSES,
  ...PHYSICALLY_OUT_STATUSES,
  ...INSPECTION_STATUSES,
]
const RETURN_CONDITION_OPTIONS = RETURN_CONDITIONS.map((condition) => condition.value)

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function getObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {}
}

const CLIENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function readClientId(value: unknown) {
  return typeof value === "string" && CLIENT_ID_PATTERN.test(value) ? value.toLowerCase() : null
}

function readOptionalText(value: unknown, maximumLength: number) {
  if (value === undefined || value === null) return ""
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length <= maximumLength ? trimmed : null
}

async function getCurrentUser() {
  const { data: session } = await auth.getSession()
  return session?.user ?? null
}

async function getAccountType(userId: string) {
  const [profile] = await db
    .select({ accountType: userProfiles.accountType })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1)
  return profile?.accountType ?? null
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

function buildCreatedRequestResult(
  requestId: string,
  item: { id: string; name: string; store: string },
  stored: { customerName: string; startDate: string; endDate: string; status: RentalStatus },
) {
  const createdAt = new Date().toISOString()
  return {
    success: true as const,
    requestId,
    request: {
      id: requestId,
      itemId: item.id,
      itemName: item.name,
      store: item.store,
      customerName: stored.customerName,
      startDate: stored.startDate,
      endDate: stored.endDate,
      status: stored.status,
      returnDeadline: getReturnDeadline(stored.endDate).toISOString(),
      approvedAt: null,
      readyForPickupAt: null,
      pickedUpAt: null,
      returnedAt: null,
      inspectedAt: null,
      clearedAt: null,
      completedAt: null,
      cancelledAt: null,
      cancelledByRole: null,
      cancellationReason: "",
      returnCondition: null,
      componentsComplete: null,
      missingComponents: "",
      damageDescription: "",
      inspectionNotes: "",
      rentableAfterInspection: null,
      scheduleConflict: null,
      pickupBlockedReason: null,
      history: [
        {
          id: `created:${requestId}`,
          fromStatus: null,
          toStatus: "Pending Approval",
          changedByRole: "renter" as const,
          note: "Rental request submitted.",
          createdAt,
        },
      ],
      ownerArchived: false,
      chatArchived: false,
      renterRatingAverage: 0,
      renterRatingCount: 0,
      itemReviewSubmitted: false,
      renterReviewSubmitted: false,
      messages: [],
    } satisfies RentalRequest,
  }
}

export async function refreshRentalOverview() {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again." }

    const accountType = await getAccountType(currentUser.id)
    return {
      success: true as const,
      overview: await getRentalOverviewForUser(currentUser.id, {
        createDueNotifications: true,
        includeShopRating: accountType === "owner",
      }),
    }
  } catch (error) {
    console.error("[v0] Rental overview could not be refreshed", error)
    return { success: false as const, error: "We couldn't load the latest rental updates." }
  }
}

export async function createRentalRequest(input: unknown) {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to request a dress." }

    const values = getObject(input)
    const itemId = typeof values.itemId === "string" ? values.itemId.trim() : ""
    if (!itemId || itemId.length > 120) {
      return { success: false as const, error: "Choose a valid dress from the catalog." }
    }
    const startDate = values.startDate
    const endDate = values.endDate
    const catalogEntry = await getStoreCatalogItem(itemId)
    const item = catalogEntry?.item

    if (!item) return { success: false as const, error: "Choose a valid dress from the catalog." }
    if (!catalogEntry?.isActive || !catalogEntry.ownerUserId) {
      return { success: false as const, error: "Only an active listing published by a shop owner can be rented." }
    }
    if (getItemAvailability(item) !== "Available") {
      return { success: false as const, error: "This dress is currently unavailable for rent." }
    }
    if (!isCalendarDate(startDate) || !isCalendarDate(endDate) || endDate < startDate) {
      return { success: false as const, error: "Choose a valid rental date range." }
    }
    const todayInManila = getManilaToday()
    if (startDate < todayInManila) {
      return { success: false as const, error: "Choose a start date that is today or later." }
    }

    const renterProfile = await getAccountType(currentUser.id)
    if (renterProfile !== "individual") {
      return { success: false as const, error: "Only renter accounts can request a dress." }
    }

    const ownerUserId = catalogEntry.ownerUserId
    const [owner] = await db
      .select({ userId: userProfiles.userId, accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerUserId))
      .limit(1)

    if (owner?.accountType !== "owner" || owner.storeName !== item.store) {
      return { success: false as const, error: "This store has not connected an owner account yet." }
    }
    if (ownerUserId === currentUser.id) {
      return { success: false as const, error: "You cannot request a dress from your own store." }
    }

    const requestId = readClientId(values.clientRequestId) ?? randomUUID()
    const customerName = (currentUser.name?.trim() || currentUser.email).slice(0, 160)

    // A retried submission (double-click, flaky network) reuses its client ID and gets the
    // reservation that was already stored instead of a second booking.
    const [existingRequest] = await db
      .select({ renterUserId: rentalRequests.renterUserId, itemId: rentalRequests.itemId, startDate: rentalRequests.startDate, endDate: rentalRequests.endDate, status: rentalRequests.status, customerName: rentalRequests.customerName })
      .from(rentalRequests)
      .where(eq(rentalRequests.id, requestId))
      .limit(1)
    if (existingRequest) {
      if (existingRequest.renterUserId !== currentUser.id || existingRequest.itemId !== item.id) {
        return { success: false as const, error: "Reload the page and submit the request again." }
      }
      return buildCreatedRequestResult(requestId, item, existingRequest)
    }

    const bookingResult = await db.transaction(async (tx) => {
      const [storedItem] = await tx
        .select({
          ownerUserId: storeItems.ownerUserId,
          inventoryCount: storeItems.inventoryCount,
          damagedCount: storeItems.damagedCount,
          availability: storeItems.availability,
          isActive: storeItems.isActive,
        })
        .from(storeItems)
        .where(eq(storeItems.id, item.id))
        .for("update")
        .limit(1)

      if (!storedItem || storedItem.ownerUserId !== ownerUserId) {
        return { success: false as const, error: "This listing is not connected to an active shop account." } as const
      }
      if (!storedItem.isActive) {
        return { success: false as const, error: "This listing is no longer available for new rentals." } as const
      }
      if (storedItem.availability !== "Available" || storedItem.inventoryCount - storedItem.damagedCount <= 0) {
        return { success: false as const, error: "This dress is currently unavailable for rent." } as const
      }

      const commitments = await tx
        .select({
          id: rentalRequests.id,
          status: rentalRequests.status,
          startDate: rentalRequests.startDate,
          endDate: rentalRequests.endDate,
        })
        .from(rentalRequests)
        .where(and(
          eq(rentalRequests.itemId, item.id),
          inArray(rentalRequests.status, ACTIVE_ITEM_STATUSES),
        ))
      const requiredUnits = requiredUnitsForBooking(commitments, { startDate, endDate }, todayInManila)
      if (requiredUnits > storedItem.inventoryCount - storedItem.damagedCount) {
        return { success: false as const, error: "All available units are already requested for some of those dates." } as const
      }

      const inserted = await tx.insert(rentalRequests).values({
        id: requestId,
        renterUserId: currentUser.id,
        ownerUserId,
        itemId: item.id,
        itemName: item.name,
        storeName: item.store,
        customerName,
        startDate,
        endDate,
        returnDeadline: getReturnDeadline(endDate),
      }).onConflictDoNothing({ target: rentalRequests.id }).returning({ id: rentalRequests.id })
      if (inserted.length === 0) return { success: true as const, duplicate: true as const }

      await insertStatusHistory(tx, {
        id: `created:${requestId}`,
        requestId,
        fromStatus: null,
        toStatus: "Pending Approval",
        changedByUserId: currentUser.id,
        changedByRole: "renter",
        note: "Rental request submitted.",
      })

      await notify(tx, {
        id: `rental-request:${requestId}`,
        userId: ownerUserId,
        type: "rental_request",
        title: "New rental request",
        message: `${customerName} requested ${item.name} from ${startDate} to ${endDate}.`,
        relatedRequestId: requestId,
      })

      return { success: true as const, duplicate: false as const }
    })

    if (!bookingResult.success) return bookingResult

    return buildCreatedRequestResult(requestId, item, { customerName, startDate, endDate, status: "Pending Approval" })
  } catch (error) {
    console.error("[v0] Rental request could not be created", error)
    return { success: false as const, error: "We couldn't submit your rental request. Please try again." }
  }
}

export async function sendRentalMessage(input: unknown) {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to send a message." }

    const values = getObject(input)
    const requestId = typeof values.requestId === "string" ? values.requestId.trim() : ""
    const body = typeof values.body === "string" ? values.body.trim() : ""

    if (!requestId || requestId.length > 100) return { success: false as const, error: "Choose a valid rental request." }
    if (!body || body.length > 1_000) return { success: false as const, error: "Messages must be between 1 and 1,000 characters." }

    const senderName = (currentUser.name?.trim() || currentUser.email).slice(0, 160)
    const messageResult = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          id: rentalRequests.id,
          renterUserId: rentalRequests.renterUserId,
          ownerUserId: rentalRequests.ownerUserId,
          itemName: rentalRequests.itemName,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(
          and(
            eq(rentalRequests.id, requestId),
            or(
              eq(rentalRequests.renterUserId, currentUser.id),
              eq(rentalRequests.ownerUserId, currentUser.id),
            ),
          ),
        )
        .for("update")

      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (!isMessagingOpen(request.status)) {
        return { success: false as const, error: "Messaging is closed for this rental request." } as const
      }

      const [profile] = await tx
        .select({ accountType: userProfiles.accountType })
        .from(userProfiles)
        .where(eq(userProfiles.userId, currentUser.id))
        .for("share")
        .limit(1)

      if (!profile) return { success: false as const, error: "Complete your account profile before messaging." } as const

      const senderRole: RentalMessage["sender"] | null =
        profile.accountType === "individual" && request.renterUserId === currentUser.id
          ? "renter"
          : profile.accountType === "owner" && request.ownerUserId === currentUser.id
            ? "owner"
            : null

      if (!senderRole) return { success: false as const, error: "You do not have permission to message this request." } as const

      const messageId = readClientId(values.clientMessageId) ?? randomUUID()
      const [existingMessage] = await tx
        .select({ requestId: rentalMessages.requestId, senderUserId: rentalMessages.senderUserId, body: rentalMessages.body, createdAt: rentalMessages.createdAt })
        .from(rentalMessages)
        .where(eq(rentalMessages.id, messageId))
        .limit(1)
      if (existingMessage) {
        if (existingMessage.senderUserId !== currentUser.id || existingMessage.requestId !== requestId) {
          return { success: false as const, error: "Reload the conversation and send the message again." } as const
        }
        return {
          success: true as const,
          message: { id: messageId, sender: senderRole, senderName, text: existingMessage.body, sentAt: existingMessage.createdAt.toISOString() },
        }
      }

      const createdAt = new Date()
      await tx.insert(rentalMessages).values({
        id: messageId,
        requestId,
        senderUserId: currentUser.id,
        senderName,
        senderRole,
        body,
        createdAt,
      })

      const recipientUserId = request.renterUserId === currentUser.id
        ? request.ownerUserId
        : request.renterUserId
      await notify(tx, {
        id: `message:${messageId}`,
        userId: recipientUserId,
        type: "message",
        title: `New message from ${senderName}`,
        message: `There is a new message about ${request.itemName}.`,
        relatedRequestId: requestId,
      })

      return {
        success: true as const,
        message: {
          id: messageId,
          sender: senderRole,
          senderName,
          text: body,
          sentAt: createdAt.toISOString(),
        },
      }
    })

    return messageResult
  } catch (error) {
    console.error("[v0] Rental message could not be saved", error)
    return { success: false as const, error: "We couldn't send your message. Please try again." }
  }
}

export async function updateRentalRequestStatus(requestIdInput: unknown, decisionInput: unknown) {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to manage requests." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    const decision = decisionInput === "approve" || decisionInput === "decline" ? decisionInput : null
    if (!requestId || requestId.length > 100 || !decision) {
      return { success: false as const, error: "Choose a valid rental request action." }
    }

    if ((await getAccountType(currentUser.id)) !== "owner") {
      return { success: false as const, error: "Only store owners can update rental requests." }
    }

    const nextStatus: RentalStatus = decision === "approve" ? "Approved" : "Declined"
    const updateResult = await db.transaction(async (tx) => {
      const [reference] = await tx
        .select({ itemId: rentalRequests.itemId })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .limit(1)
      if (!reference) return { success: false as const, error: "Rental request not found." } as const

      const [lockedItem] = await tx
        .select({
          ownerUserId: storeItems.ownerUserId,
          inventoryCount: storeItems.inventoryCount,
          damagedCount: storeItems.damagedCount,
          availability: storeItems.availability,
          isActive: storeItems.isActive,
        })
        .from(storeItems)
        .where(eq(storeItems.id, reference.itemId))
        .for("update")
        .limit(1)

      const [request] = await tx
        .select({
          id: rentalRequests.id,
          itemId: rentalRequests.itemId,
          renterUserId: rentalRequests.renterUserId,
          itemName: rentalRequests.itemName,
          startDate: rentalRequests.startDate,
          endDate: rentalRequests.endDate,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .for("update")

      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (request.status !== "Pending Approval") {
        return { success: false as const, error: "Only pending requests can be approved or declined." } as const
      }
      if (!canTransitionRentalStatus(request.status, nextStatus)) {
        return { success: false as const, error: "That status change is not allowed for this request." } as const
      }

      if (decision === "approve") {
        if (!lockedItem || lockedItem.ownerUserId !== currentUser.id || !lockedItem.isActive) {
          return { success: false as const, error: "The listing is no longer active in your shop." } as const
        }
        if (lockedItem.availability !== "Available" || lockedItem.inventoryCount - lockedItem.damagedCount <= 0) {
          return { success: false as const, error: "This listing is currently unavailable for new rentals." } as const
        }

        const commitments = await tx
          .select({
            id: rentalRequests.id,
            status: rentalRequests.status,
            startDate: rentalRequests.startDate,
            endDate: rentalRequests.endDate,
          })
          .from(rentalRequests)
          .where(and(
            eq(rentalRequests.itemId, request.itemId),
            inArray(rentalRequests.status, ACTIVE_ITEM_STATUSES),
          ))
        const otherCommitments: ItemCommitment[] = commitments.filter((commitment) => commitment.id !== request.id)
        const requiredUnits = requiredUnitsForBooking(
          otherCommitments,
          { startDate: request.startDate, endDate: request.endDate },
          getManilaToday(),
        )
        if (requiredUnits > lockedItem.inventoryCount - lockedItem.damagedCount) {
          return { success: false as const, error: "There is not enough stock to approve this request for those dates." } as const
        }

        const [message] = await tx
          .select({ id: rentalMessages.id })
          .from(rentalMessages)
          .where(eq(rentalMessages.requestId, requestId))
          .limit(1)
        if (!message) {
          return { success: false as const, error: "Send or receive a message before approving this request." } as const
        }
      }

      const now = new Date()
      const [updatedRequest] = await tx
        .update(rentalRequests)
        .set(decision === "approve"
          ? {
              status: nextStatus,
              approvedAt: now,
              approvedByUserId: currentUser.id,
              returnDeadline: getReturnDeadline(request.endDate),
            }
          : { status: nextStatus })
        .where(and(
          eq(rentalRequests.id, requestId),
          eq(rentalRequests.ownerUserId, currentUser.id),
          eq(rentalRequests.status, "Pending Approval"),
        ))
        .returning({ id: rentalRequests.id })

      if (!updatedRequest) {
        return { success: false as const, error: "This request has already been processed." } as const
      }

      await insertStatusHistory(tx, {
        requestId,
        fromStatus: request.status,
        toStatus: nextStatus,
        changedByUserId: currentUser.id,
        changedByRole: "owner",
        note: decision === "approve"
          ? "Reservation approved. Item is reserved for the agreed dates and has not been handed over yet."
          : "Request declined. No pickup or active rental will follow.",
      })

      await notify(tx, {
        id: `rental-status:${requestId}:${decision === "approve" ? "approved" : "declined"}`,
        userId: request.renterUserId,
        type: "rental_status",
        title: decision === "approve" ? "Rental request approved" : "Rental request declined",
        message: decision === "approve"
          ? `${request.itemName} is approved for ${request.startDate} to ${request.endDate}. Please coordinate with the shop for pickup.`
          : `Your request for ${request.itemName} was declined.`,
        relatedRequestId: requestId,
      })

      return { success: true as const }
    })

    if (!updateResult.success) return updateResult

    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Rental request status could not be updated", error)
    return { success: false as const, error: "We couldn't update the rental request. Please try again." }
  }
}

export async function markRentalReadyForPickup(requestIdInput: unknown): Promise<ActionResult> {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to update this reservation." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    if (!requestId || requestId.length > 100) return { success: false as const, error: "Choose a valid rental request." }
    if ((await getAccountType(currentUser.id)) !== "owner") {
      return { success: false as const, error: "Only the store owner can prepare an item for pickup." }
    }

    const result = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          id: rentalRequests.id,
          renterUserId: rentalRequests.renterUserId,
          itemName: rentalRequests.itemName,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .for("update")
      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (!canTransitionRentalStatus(request.status, "Ready for Pickup")) {
        return { success: false as const, error: "Only an approved reservation can be prepared for pickup." } as const
      }

      const now = new Date()
      const [updated] = await tx
        .update(rentalRequests)
        .set({ status: "Ready for Pickup", readyForPickupAt: now, readyByUserId: currentUser.id })
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id), eq(rentalRequests.status, "Approved")))
        .returning({ id: rentalRequests.id })
      if (!updated) return { success: false as const, error: "This reservation has already been updated." } as const

      await insertStatusHistory(tx, {
        requestId,
        fromStatus: "Approved",
        toStatus: "Ready for Pickup",
        changedByUserId: currentUser.id,
        changedByRole: "owner",
        note: "Item prepared and ready for pickup. Not yet collected by the renter.",
      })
      await notify(tx, {
        id: `rental-status:${requestId}:ready-for-pickup`,
        userId: request.renterUserId,
        type: "rental_status",
        title: "Item ready for pickup",
        message: `${request.itemName} is ready for collection. Confirm the pickup with the shop when you receive it.`,
        relatedRequestId: requestId,
      })
      return { success: true as const }
    })

    if (!result.success) return result
    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Rental could not be marked ready for pickup", error)
    return { success: false as const, error: "We couldn't update this reservation. Please try again." }
  }
}

export async function confirmRentalPickup(requestIdInput: unknown): Promise<ActionResult> {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to confirm pickup." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    if (!requestId || requestId.length > 100) return { success: false as const, error: "Choose a valid rental request." }
    if ((await getAccountType(currentUser.id)) !== "owner") {
      return { success: false as const, error: "Only the store owner can confirm that an item was picked up." }
    }

    const result = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          id: rentalRequests.id,
          itemId: rentalRequests.itemId,
          renterUserId: rentalRequests.renterUserId,
          itemName: rentalRequests.itemName,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .for("update")
      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (!canTransitionRentalStatus(request.status, "Ongoing")) {
        return { success: false as const, error: "Only an item marked Ready for Pickup can be confirmed as collected." } as const
      }

      // Lock the listing before counting held units so two pickups cannot both claim the last unit.
      const [itemStock] = await tx
        .select({
          inventoryCount: storeItems.inventoryCount,
          damagedCount: storeItems.damagedCount,
        })
        .from(storeItems)
        .where(eq(storeItems.id, request.itemId))
        .for("update")
        .limit(1)
      if (!itemStock) {
        return { success: false as const, error: "This listing could not be found, so pickup cannot be confirmed." } as const
      }

      const heldUnits = await tx
        .select({ id: rentalRequests.id, status: rentalRequests.status })
        .from(rentalRequests)
        .where(and(
          eq(rentalRequests.itemId, request.itemId),
          inArray(rentalRequests.status, HELD_UNIT_STATUSES),
        ))
      const pickupBlockedReason = describePickupInventoryBlock({
        itemName: request.itemName,
        inventoryCount: itemStock.inventoryCount,
        damagedCount: itemStock.damagedCount,
        otherUnits: heldUnits.filter((unit) => unit.id !== request.id),
      })
      if (pickupBlockedReason) {
        return { success: false as const, error: pickupBlockedReason } as const
      }

      const now = new Date()
      const [updated] = await tx
        .update(rentalRequests)
        .set({ status: "Ongoing", pickedUpAt: now, pickedUpByUserId: currentUser.id })
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id), eq(rentalRequests.status, "Ready for Pickup")))
        .returning({ id: rentalRequests.id })
      if (!updated) return { success: false as const, error: "This reservation has already been updated." } as const

      await insertStatusHistory(tx, {
        requestId,
        fromStatus: "Ready for Pickup",
        toStatus: "Ongoing",
        changedByUserId: currentUser.id,
        changedByRole: "owner",
        note: "Renter collected the item. The rental is now ongoing.",
      })
      await notify(tx, {
        id: `rental-status:${requestId}:picked-up`,
        userId: request.renterUserId,
        type: "rental_status",
        title: "Item pickup confirmed",
        message: `You have collected ${request.itemName}. Please return it by the agreed return deadline.`,
        relatedRequestId: requestId,
      })
      return { success: true as const }
    })

    if (!result.success) return result
    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Rental pickup could not be confirmed", error)
    return { success: false as const, error: "We couldn't confirm this pickup. Please try again." }
  }
}

export async function cancelRentalRequest(requestIdInput: unknown, reasonInput: unknown): Promise<ActionResult> {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to cancel this reservation." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    const reason = typeof reasonInput === "string" ? reasonInput.trim() : ""
    if (!requestId || requestId.length > 100) {
      return { success: false as const, error: "Choose a valid rental request." }
    }
    if (reason.length < 3 || reason.length > 500) {
      return { success: false as const, error: "Give a cancellation reason between 3 and 500 characters." }
    }

    const accountType = await getAccountType(currentUser.id)
    if (!accountType) return { success: false as const, error: "Complete your account profile before cancelling." }

    const result = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          id: rentalRequests.id,
          renterUserId: rentalRequests.renterUserId,
          ownerUserId: rentalRequests.ownerUserId,
          itemName: rentalRequests.itemName,
          customerName: rentalRequests.customerName,
          storeName: rentalRequests.storeName,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(eq(rentalRequests.id, requestId))
        .for("update")
      if (!request) return { success: false as const, error: "Rental request not found." } as const

      const role: "renter" | "owner" | null =
        accountType === "individual" && request.renterUserId === currentUser.id
          ? "renter"
          : accountType === "owner" && request.ownerUserId === currentUser.id
            ? "owner"
            : null
      if (!role) return { success: false as const, error: "You do not have permission to cancel this rental." } as const

      if (!canRenterCancel(request.status)) {
        if (request.status === "Ongoing" || request.status === "Overdue" || request.status === "Returned" || request.status === "Clearance") {
          return { success: false as const, error: "This item has already been collected. Use the return process instead of cancellation." } as const
        }
        return { success: false as const, error: "This rental can no longer be cancelled." } as const
      }

      const now = new Date()
      const [updated] = await tx
        .update(rentalRequests)
        .set({
          status: "Cancelled",
          cancelledAt: now,
          cancelledByUserId: currentUser.id,
          cancelledByRole: role,
          cancellationReason: reason,
        })
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.status, request.status)))
        .returning({ id: rentalRequests.id })
      if (!updated) return { success: false as const, error: "This reservation has already been updated." } as const

      await insertStatusHistory(tx, {
        requestId,
        fromStatus: request.status,
        toStatus: "Cancelled",
        changedByUserId: currentUser.id,
        changedByRole: role,
        note: `Cancelled by ${role} before pickup: ${reason}`,
      })

      const recipientUserId = role === "renter" ? request.ownerUserId : request.renterUserId
      await notify(tx, {
        id: `rental-status:${requestId}:cancelled:${role}`,
        userId: recipientUserId,
        type: "rental_status",
        title: role === "renter" ? "Reservation cancelled by renter" : "Reservation cancelled by shop",
        message: role === "renter"
          ? `${request.customerName} cancelled the reservation for ${request.itemName}. Reason: ${reason}`
          : `Your reservation for ${request.itemName} at ${request.storeName} was cancelled. Reason: ${reason}`,
        relatedRequestId: requestId,
      })
      return { success: true as const }
    })

    if (!result.success) return result
    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Rental reservation could not be cancelled", error)
    return { success: false as const, error: "We couldn't cancel this reservation. Please try again." }
  }
}

export async function recordRentalReturn(requestIdInput: unknown): Promise<ActionResult> {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to record a return." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    if (!requestId || requestId.length > 100) {
      return { success: false as const, error: "Choose a valid rental request." }
    }
    if ((await getAccountType(currentUser.id)) !== "owner") {
      return { success: false as const, error: "Only the store owner can record this return." }
    }

    const returnResult = await db.transaction(async (tx) => {
      const [reference] = await tx
        .select({ itemId: rentalRequests.itemId })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .limit(1)
      if (!reference) return { success: false as const, error: "Rental request not found." } as const

      await tx
        .select({ id: storeItems.id })
        .from(storeItems)
        .where(eq(storeItems.id, reference.itemId))
        .for("update")

      const [request] = await tx
        .select({
          id: rentalRequests.id,
          renterUserId: rentalRequests.renterUserId,
          itemName: rentalRequests.itemName,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .for("update")

      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (request.status === "Returned") {
        return { success: false as const, error: "This return has already been recorded." } as const
      }
      if (!canTransitionRentalStatus(request.status, "Returned")) {
        return { success: false as const, error: "Only an ongoing or overdue rental can be recorded as returned." } as const
      }

      const now = new Date()
      const [updatedRequest] = await tx
        .update(rentalRequests)
        .set({ status: "Returned", returnedAt: now, returnedByUserId: currentUser.id })
        .where(and(
          eq(rentalRequests.id, requestId),
          eq(rentalRequests.ownerUserId, currentUser.id),
          eq(rentalRequests.status, request.status),
        ))
        .returning({ id: rentalRequests.id })

      if (!updatedRequest) {
        return { success: false as const, error: "This rental has already been updated." } as const
      }

      await insertStatusHistory(tx, {
        requestId,
        fromStatus: request.status,
        toStatus: "Returned",
        changedByUserId: currentUser.id,
        changedByRole: "owner",
        note: request.status === "Overdue"
          ? "Item returned after the return deadline. Awaiting inspection."
          : "Item physically returned. Awaiting inspection.",
      })
      await notify(tx, {
        id: `rental-status:${requestId}:returned`,
        userId: request.renterUserId,
        type: "rental_status",
        title: "Return recorded",
        message: `${request.itemName} was recorded as returned. The shop will inspect its condition before completing the rental.`,
        relatedRequestId: requestId,
      })
      return { success: true as const }
    })

    if (!returnResult.success) return returnResult
    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Rental return could not be recorded", error)
    return { success: false as const, error: "We couldn't record this return. Please try again." }
  }
}

export async function submitReturnInspection(requestIdInput: unknown, input: unknown): Promise<ActionResult> {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to inspect this return." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    if (!requestId || requestId.length > 100) return { success: false as const, error: "Choose a valid rental request." }

    const values = getObject(input)
    const condition = typeof values.condition === "string" && RETURN_CONDITION_OPTIONS.includes(values.condition as ReturnCondition)
      ? (values.condition as ReturnCondition)
      : null
    const componentsComplete = values.componentsComplete
    const rentable = values.rentable
    const missingComponents = readOptionalText(values.missingComponents, 500)
    const damageDescription = readOptionalText(values.damageDescription, 1_000)
    const notes = readOptionalText(values.notes, 1_000)

    if (!condition) return { success: false as const, error: "Choose the condition of the returned item." }
    if (typeof componentsComplete !== "boolean") {
      return { success: false as const, error: "Confirm whether all components were returned." }
    }
    if (typeof rentable !== "boolean") {
      return { success: false as const, error: "Confirm whether the item is fit to be rented again." }
    }
    if (missingComponents === null || damageDescription === null || notes === null) {
      return { success: false as const, error: "Keep inspection notes within the allowed length." }
    }
    if (!componentsComplete && missingComponents.length < 2) {
      return { success: false as const, error: "List the missing components." }
    }
    if (condition === "Incomplete" && componentsComplete) {
      return { success: false as const, error: "Mark components as incomplete when the return condition is Incomplete." }
    }
    if (condition === "Damaged" && damageDescription.length < 2) {
      return { success: false as const, error: "Describe the damage found on the item." }
    }
    if ((condition === "Damaged" || condition === "Incomplete" || !componentsComplete) && rentable) {
      return { success: false as const, error: "A damaged or incomplete item cannot be marked fit to rent." }
    }
    if ((await getAccountType(currentUser.id)) !== "owner") {
      return { success: false as const, error: "Only the store owner can inspect a returned item." }
    }

    const result = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          id: rentalRequests.id,
          renterUserId: rentalRequests.renterUserId,
          itemName: rentalRequests.itemName,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .for("update")
      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (!canTransitionRentalStatus(request.status, "Clearance")) {
        return { success: false as const, error: "Record the item return before submitting its inspection." } as const
      }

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
          inspectedAt: now,
          inspectedByUserId: currentUser.id,
        })
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id), eq(rentalRequests.status, "Returned")))
        .returning({ id: rentalRequests.id })
      if (!updated) return { success: false as const, error: "This return has already been inspected." } as const

      await insertStatusHistory(tx, {
        requestId,
        fromStatus: "Returned",
        toStatus: "Clearance",
        changedByUserId: currentUser.id,
        changedByRole: "owner",
        note: `Inspection recorded: ${RETURN_CONDITION_LABELS[condition]}${componentsComplete ? ", complete components" : `, missing components (${missingComponents})`}; ${rentable ? "fit to rent again" : "not fit to rent"}.`,
      })
      await notify(tx, {
        id: `rental-status:${requestId}:inspected`,
        userId: request.renterUserId,
        type: "rental_status",
        title: "Return inspection recorded",
        message: `Your return for ${request.itemName} was inspected (${RETURN_CONDITION_LABELS[condition]}). It is now awaiting clearance.`,
        relatedRequestId: requestId,
      })
      return { success: true as const }
    })

    if (!result.success) return result
    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Return inspection could not be saved", error)
    return { success: false as const, error: "We couldn't save the return inspection. Please try again." }
  }
}

export async function completeRentalClearance(requestIdInput: unknown, confirmInput: unknown): Promise<ActionResult> {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to complete a rental." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    if (!requestId || requestId.length > 100) return { success: false as const, error: "Choose a valid rental request." }
    if (confirmInput !== true) {
      return { success: false as const, error: "Confirm the return inspection before completing this rental." }
    }
    if ((await getAccountType(currentUser.id)) !== "owner") {
      return { success: false as const, error: "Only the store owner can complete this rental." }
    }

    const completionResult = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          id: rentalRequests.id,
          itemId: rentalRequests.itemId,
          renterUserId: rentalRequests.renterUserId,
          itemName: rentalRequests.itemName,
          status: rentalRequests.status,
          rentableAfterInspection: rentalRequests.rentableAfterInspection,
        })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .for("update")

      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (!canTransitionRentalStatus(request.status, "Completed")) {
        return { success: false as const, error: "Inspect the returned item and confirm clearance before completing this rental." } as const
      }
      if (request.rentableAfterInspection === null) {
        return { success: false as const, error: "Complete the return inspection before completing this rental." } as const
      }

      const [item] = await tx
        .select({ id: storeItems.id, inventoryCount: storeItems.inventoryCount, damagedCount: storeItems.damagedCount })
        .from(storeItems)
        .where(eq(storeItems.id, request.itemId))
        .for("update")
        .limit(1)

      const damagedUnit = request.rentableAfterInspection === false
      if (damagedUnit && item) {
        await tx
          .update(storeItems)
          .set({ damagedCount: Math.min(item.inventoryCount, item.damagedCount + 1), updatedAt: new Date() })
          .where(eq(storeItems.id, item.id))
      }

      const now = new Date()
      const [updatedRequest] = await tx
        .update(rentalRequests)
        .set({ status: "Completed", clearedAt: now, clearedByUserId: currentUser.id, completedAt: now })
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id), eq(rentalRequests.status, "Clearance")))
        .returning({ id: rentalRequests.id })

      if (!updatedRequest) {
        return { success: false as const, error: "This rental has already been updated." } as const
      }

      await insertStatusHistory(tx, {
        requestId,
        fromStatus: "Clearance",
        toStatus: "Completed",
        changedByUserId: currentUser.id,
        changedByRole: "owner",
        note: damagedUnit
          ? "Clearance confirmed. Item is not fit to rent; the unit moved to damaged stock and stays unavailable."
          : "Clearance confirmed. Item is fit to rent and has been released back to available stock.",
      })
      await notify(tx, {
        id: `rental-completed:${requestId}:clearance`,
        userId: request.renterUserId,
        type: "rental_completed",
        title: "Rental completed",
        message: damagedUnit
          ? `Your rental of ${request.itemName} is complete. The shop recorded an inspection note for the returned item.`
          : `Your rental of ${request.itemName} is complete. You can now review the item.`,
        relatedRequestId: requestId,
      })
      return { success: true as const }
    })

    if (!completionResult.success) return completionResult
    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Rental could not be marked as completed", error)
    return { success: false as const, error: "We couldn't complete this rental. Please try again." }
  }
}

export async function updateOwnerCompletedRentalHistory(requestIdInput: unknown, actionInput: unknown) {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to update rental history." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    const action = actionInput === "archive" || actionInput === "restore" || actionInput === "delete"
      ? actionInput
      : null
    if (!requestId || requestId.length > 100 || !action) {
      return { success: false as const, error: "Choose a valid completed rental action." }
    }

    if ((await getAccountType(currentUser.id)) !== "owner") {
      return { success: false as const, error: "Only the shop owner can manage completed rentals." }
    }

    const result = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          status: rentalRequests.status,
          ownerArchivedAt: rentalRequests.ownerArchivedAt,
          ownerDeletedAt: rentalRequests.ownerDeletedAt,
        })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
        .for("update")

      if (!request) return { success: false as const, error: "Rental not found in your shop history." } as const
      if (request.status !== "Completed") {
        return { success: false as const, error: "Only completed rentals with past customers can be archived or deleted." } as const
      }
      if (request.ownerDeletedAt) {
        return { success: false as const, error: "This rental has already been removed from your history." } as const
      }
      if (action === "restore" && !request.ownerArchivedAt) {
        return { success: false as const, error: "This rental is not archived." } as const
      }

      if (action === "archive") {
        await tx
          .update(rentalRequests)
          .set({ ownerArchivedAt: new Date() })
          .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
      } else if (action === "restore") {
        await tx
          .update(rentalRequests)
          .set({ ownerArchivedAt: null })
          .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
      } else {
        await tx
          .update(rentalRequests)
          .set({ ownerDeletedAt: new Date() })
          .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.ownerUserId, currentUser.id)))
      }

      return { success: true as const }
    })

    if (!result.success) return result

    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Completed rental history could not be updated", error)
    return { success: false as const, error: "We couldn't update this rental. Please try again." }
  }
}

export async function setRenterChatArchived(requestIdInput: unknown, archivedInput: unknown) {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to archive this chat." }

    const requestId = typeof requestIdInput === "string" ? requestIdInput.trim() : ""
    if (!requestId || requestId.length > 100 || typeof archivedInput !== "boolean") {
      return { success: false as const, error: "Choose a valid past rental chat." }
    }

    if ((await getAccountType(currentUser.id)) !== "individual") {
      return { success: false as const, error: "Only the renter can archive this chat." }
    }

    const result = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({ status: rentalRequests.status })
        .from(rentalRequests)
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.renterUserId, currentUser.id)))
        .for("update")

      if (!request) return { success: false as const, error: "Rental chat not found." } as const
      if (request.status !== "Completed") {
        return { success: false as const, error: "Only completed rental chats can be archived." } as const
      }

      await tx
        .update(rentalRequests)
        .set({ renterChatArchivedAt: archivedInput ? new Date() : null })
        .where(and(eq(rentalRequests.id, requestId), eq(rentalRequests.renterUserId, currentUser.id)))

      return { success: true as const }
    })

    if (!result.success) return result

    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Renter chat archive could not be updated", error)
    return { success: false as const, error: "We couldn't update this chat. Please try again." }
  }
}

export async function submitRentalReview(input: unknown) {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to leave a review." }

    const values = getObject(input)
    const requestId = typeof values.requestId === "string" ? values.requestId.trim() : ""
    const rating = values.rating
    const comment = typeof values.comment === "string" ? values.comment.trim() : ""
    if (!requestId || requestId.length > 100) {
      return { success: false as const, error: "Choose a valid rental request." }
    }
    if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5) {
      return { success: false as const, error: "Choose a rating from 1 to 5 stars." }
    }
    if (comment.length > 1_000) {
      return { success: false as const, error: "Reviews must be 1,000 characters or fewer." }
    }

    const profile = await getAccountType(currentUser.id)
    if (!profile) return { success: false as const, error: "Complete your profile before leaving a review." }

    const reviewResult = await db.transaction(async (tx) => {
      const [request] = await tx
        .select({
          id: rentalRequests.id,
          itemId: rentalRequests.itemId,
          renterUserId: rentalRequests.renterUserId,
          ownerUserId: rentalRequests.ownerUserId,
          status: rentalRequests.status,
        })
        .from(rentalRequests)
        .where(
          and(
            eq(rentalRequests.id, requestId),
            or(eq(rentalRequests.renterUserId, currentUser.id), eq(rentalRequests.ownerUserId, currentUser.id)),
          ),
        )
        .for("update")

      if (!request) return { success: false as const, error: "Rental request not found." } as const
      if (request.status !== "Completed") {
        return { success: false as const, error: "Reviews are available after the rental is completed." } as const
      }

      const reviewType = profile === "individual" && request.renterUserId === currentUser.id
        ? "item"
        : profile === "owner" && request.ownerUserId === currentUser.id
          ? "renter"
          : null
      if (!reviewType) {
        return { success: false as const, error: "You do not have permission to review this rental." } as const
      }

      const [savedReview] = await tx
        .insert(rentalReviews)
        .values({
          id: randomUUID(),
          requestId,
          itemId: request.itemId,
          reviewerUserId: currentUser.id,
          reviewerName: currentUser.name?.trim() || currentUser.email,
          targetUserId: reviewType === "renter" ? request.renterUserId : null,
          reviewType,
          rating,
          comment,
        })
        .onConflictDoNothing()
        .returning({ id: rentalReviews.id })

      if (!savedReview) {
        return { success: false as const, error: "You already left a review for this rental." } as const
      }

      return { success: true as const, reviewType, itemId: request.itemId }
    })

    if (!reviewResult.success) return reviewResult

    const [overview, catalogEntry] = await Promise.all([
      getRentalOverviewForUser(currentUser.id),
      reviewResult.reviewType === "item" ? getStoreCatalogItem(reviewResult.itemId) : Promise.resolve(null),
    ])

    return {
      success: true as const,
      overview,
      item: reviewResult.reviewType === "item" ? catalogEntry?.item ?? null : undefined,
    }
  } catch (error) {
    console.error("[v0] Rental review could not be saved", error)
    return { success: false as const, error: "We couldn't save your review. Please try again." }
  }
}

export async function markNotificationRead(notificationIdInput: unknown) {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to manage notifications." }

    const notificationId = typeof notificationIdInput === "string" ? notificationIdInput.trim() : ""
    if (!notificationId || notificationId.length > 250) {
      return { success: false as const, error: "Choose a valid notification." }
    }

    const [updatedNotification] = await db
      .update(notifications)
      .set({ read: true })
      .where(and(eq(notifications.id, notificationId), eq(notifications.userId, currentUser.id)))
      .returning({ id: notifications.id })

    if (!updatedNotification) return { success: false as const, error: "Notification not found." }

    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Notification could not be marked read", error)
    return { success: false as const, error: "We couldn't update this notification. Please try again." }
  }
}

export async function markAllNotificationsRead() {
  try {
    const currentUser = await getCurrentUser()
    if (!currentUser) return { success: false as const, error: "Your session expired. Sign in again to manage notifications." }

    await db
      .update(notifications)
      .set({ read: true })
      .where(and(eq(notifications.userId, currentUser.id), eq(notifications.read, false)))

    return { success: true as const, overview: await getRentalOverviewForUser(currentUser.id) }
  } catch (error) {
    console.error("[v0] Notifications could not be marked read", error)
    return { success: false as const, error: "We couldn't update your notifications. Please try again." }
  }
}
