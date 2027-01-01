import { randomUUID } from "node:crypto"
import { and, asc, eq, inArray } from "drizzle-orm"
import { db } from "@/lib/db"
import { inventoryConflicts, notifications, rentalRequests, storeItems } from "@/lib/db/schema"
import {
  RESERVATION_CONFLICT_STATUSES,
  findUnfulfillableReservationsForInventory,
  getManilaToday,
} from "@/lib/rental-availability"
import { HELD_UNIT_STATUSES } from "@/lib/rental-lifecycle"

const TRACKED_ITEM_STATUSES = [
  ...HELD_UNIT_STATUSES,
  ...RESERVATION_CONFLICT_STATUSES,
] as const

function formatCalendarDate(date: string) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${date}T12:00:00.000Z`))
}

function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return count === 1 ? singular : plural
}

function buildConflictMessage(input: {
  itemName: string
  availableUnits: number
  requiredUnits: number
  reservationStart: string
  reservationEnd: string
  overdue?: { customerName: string; endDate: string }
}) {
  const availablePhrase = input.availableUnits === 0
    ? "No other rentable unit is free"
    : `Only ${input.availableUnits} rentable ${pluralize(input.availableUnits, "unit")} ${input.availableUnits === 1 ? "is" : "are"} free`
  const demandPhrase = input.requiredUnits === 1
    ? "a reservation is scheduled"
    : `${input.requiredUnits} overlapping reservations are scheduled`
  const range = `${formatCalendarDate(input.reservationStart)}–${formatCalendarDate(input.reservationEnd)}`
  const overduePrefix = input.overdue
    ? `${input.itemName} is still out with ${input.overdue.customerName} (due ${formatCalendarDate(input.overdue.endDate)}). `
    : `${input.itemName}: `
  const requiredPhrase = `${input.requiredUnits} ${pluralize(input.requiredUnits, "unit")} ${input.requiredUnits === 1 ? "is" : "are"} required for the affected dates, but only ${input.availableUnits} ${input.availableUnits === 1 ? "is" : "are"} available.`

  return `${overduePrefix}${availablePhrase}, while ${demandPhrase} for ${range}. ${requiredPhrase} Resolve the conflict before pickup — existing reservations were not cancelled.`
}

/**
 * Re-evaluates approved / ready-for-pickup reservations for the given items against current
 * rentable stock. Active conflict rows make repeated checks idempotent, resolved conflicts are
 * closed, and a genuinely recurring shortage opens a new incident with a new notification.
 */
export async function recheckInventoryConflicts(itemIds: string[], options: { today?: string } = {}) {
  const ids = Array.from(new Set(itemIds.filter((id): id is string => typeof id === "string" && id.length > 0)))
  if (ids.length === 0) return { created: 0, resolved: 0 }

  const today = options.today ?? getManilaToday()

  return db.transaction(async (tx) => {
    const now = new Date()
    // Lock listing rows in a stable order so concurrent reservations, inventory edits, and
    // re-checks for the same dress cannot create overlapping active incidents.
    const items = await tx
      .select({
        id: storeItems.id,
        name: storeItems.name,
        ownerUserId: storeItems.ownerUserId,
        inventoryCount: storeItems.inventoryCount,
        damagedCount: storeItems.damagedCount,
      })
      .from(storeItems)
      .where(inArray(storeItems.id, ids))
      .orderBy(asc(storeItems.id))
      .for("update")

    if (items.length === 0) return { created: 0, resolved: 0 }
    const existingItemIds = items.map((item) => item.id)

    const [requests, conflictRows] = await Promise.all([
      tx
        .select({
          id: rentalRequests.id,
          itemId: rentalRequests.itemId,
          status: rentalRequests.status,
          startDate: rentalRequests.startDate,
          endDate: rentalRequests.endDate,
          customerName: rentalRequests.customerName,
        })
        .from(rentalRequests)
        .where(
          and(
            inArray(rentalRequests.itemId, existingItemIds),
            inArray(rentalRequests.status, TRACKED_ITEM_STATUSES),
          ),
        ),
      tx
        .select({
          id: inventoryConflicts.id,
          itemId: inventoryConflicts.itemId,
          reservationId: inventoryConflicts.reservationId,
          status: inventoryConflicts.status,
          requiredUnits: inventoryConflicts.requiredUnits,
          availableUnits: inventoryConflicts.availableUnits,
          notificationId: inventoryConflicts.notificationId,
        })
        .from(inventoryConflicts)
        .where(inArray(inventoryConflicts.itemId, existingItemIds)),
    ])

    const requestsByItem = new Map<string, typeof requests>()
    for (const request of requests) {
      const list = requestsByItem.get(request.itemId) ?? []
      list.push(request)
      requestsByItem.set(request.itemId, list)
    }
    const conflictsByItem = new Map<string, typeof conflictRows>()
    for (const conflict of conflictRows) {
      const list = conflictsByItem.get(conflict.itemId) ?? []
      list.push(conflict)
      conflictsByItem.set(conflict.itemId, list)
    }

    let created = 0
    let resolved = 0

    for (const item of items) {
      const itemRequests = requestsByItem.get(item.id) ?? []
      const heldCommitments = itemRequests
        .filter((request) => (HELD_UNIT_STATUSES as readonly string[]).includes(request.status))
        .map((request) => ({
          status: request.status,
          startDate: request.startDate,
          endDate: request.endDate,
        }))
      const reservations = itemRequests
        .filter((request) => (RESERVATION_CONFLICT_STATUSES as readonly string[]).includes(request.status))
        .map((request) => ({
          id: request.id,
          status: request.status,
          startDate: request.startDate,
          endDate: request.endDate,
        }))
      const unfulfillable = findUnfulfillableReservationsForInventory({
        inventoryCount: item.inventoryCount,
        damagedCount: item.damagedCount,
        heldCommitments,
        reservations,
        today,
      })
      const unfulfillableIds = new Set(unfulfillable.map((reservation) => reservation.id))
      const itemConflicts = conflictsByItem.get(item.id) ?? []
      const activeConflicts = itemConflicts.filter((conflict) => conflict.status === "active")

      for (const conflict of activeConflicts) {
        if (unfulfillableIds.has(conflict.reservationId)) continue
        await tx
          .update(inventoryConflicts)
          .set({ status: "resolved", resolvedAt: now, lastDetectedAt: now })
          .where(and(eq(inventoryConflicts.id, conflict.id), eq(inventoryConflicts.status, "active")))
        if (conflict.notificationId) {
          await tx
            .update(notifications)
            .set({ read: true })
            .where(and(
              eq(notifications.id, conflict.notificationId),
              eq(notifications.userId, item.ownerUserId),
            ))
        }
        resolved += 1
      }

      const activeByReservation = new Map(
        activeConflicts
          .filter((conflict) => unfulfillableIds.has(conflict.reservationId))
          .map((conflict) => [conflict.reservationId, conflict]),
      )
      const overdueRequest = itemRequests
        .filter((request) => request.status === "Overdue")
        .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id))[0]

      for (const reservation of unfulfillable) {
        const existing = activeByReservation.get(reservation.id)
        if (existing) {
          const shortageChanged = existing.requiredUnits !== reservation.peakConcurrentReservations
            || existing.availableUnits !== reservation.availableUnits
          await tx
            .update(inventoryConflicts)
            .set({
              requiredUnits: reservation.peakConcurrentReservations,
              availableUnits: reservation.availableUnits,
              lastDetectedAt: now,
            })
            .where(eq(inventoryConflicts.id, existing.id))
          if (shortageChanged && existing.notificationId) {
            const isOverdueNotification = overdueRequest
              ? existing.notificationId === `overdue-conflict:${overdueRequest.id}:${reservation.id}`
              : false
            await tx
              .update(notifications)
              .set({
                message: buildConflictMessage({
                  itemName: item.name,
                  availableUnits: reservation.availableUnits,
                  requiredUnits: reservation.peakConcurrentReservations,
                  reservationStart: reservation.startDate,
                  reservationEnd: reservation.endDate,
                  overdue: isOverdueNotification && overdueRequest
                    ? { customerName: overdueRequest.customerName, endDate: overdueRequest.endDate }
                    : undefined,
                }),
              })
              .where(and(
                eq(notifications.id, existing.notificationId),
                eq(notifications.userId, item.ownerUserId),
              ))
          }
          continue
        }

        const hasPriorConflict = itemConflicts.some((conflict) => conflict.reservationId === reservation.id)
        const conflictId = randomUUID()
        const useOverdueNotification = !hasPriorConflict && Boolean(overdueRequest)
        const notificationId = useOverdueNotification && overdueRequest
          ? `overdue-conflict:${overdueRequest.id}:${reservation.id}`
          : `inventory-conflict:${conflictId}`

        await tx
          .insert(notifications)
          .values({
            id: notificationId,
            userId: item.ownerUserId,
            type: "rental_status",
            title: useOverdueNotification
              ? "Overdue rental conflicts with an upcoming reservation"
              : "Inventory shortage affecting an upcoming reservation",
            message: buildConflictMessage({
              itemName: item.name,
              availableUnits: reservation.availableUnits,
              requiredUnits: reservation.peakConcurrentReservations,
              reservationStart: reservation.startDate,
              reservationEnd: reservation.endDate,
              overdue: useOverdueNotification && overdueRequest
                ? { customerName: overdueRequest.customerName, endDate: overdueRequest.endDate }
                : undefined,
            }),
            relatedRequestId: useOverdueNotification && overdueRequest ? overdueRequest.id : reservation.id,
          })
          .onConflictDoNothing()

        const inserted = await tx
          .insert(inventoryConflicts)
          .values({
            id: conflictId,
            ownerUserId: item.ownerUserId,
            itemId: item.id,
            reservationId: reservation.id,
            status: "active",
            requiredUnits: reservation.peakConcurrentReservations,
            availableUnits: reservation.availableUnits,
            notificationId,
            firstDetectedAt: now,
            lastDetectedAt: now,
          })
          .returning({ id: inventoryConflicts.id })

        if (inserted.length > 0) created += 1
      }
    }

    return { created, resolved }
  })
}

/** Re-checks every item that still has an active conflict so stale warnings clear as inventory recovers. */
export async function recheckActiveInventoryConflicts(today = getManilaToday()) {
  const rows = await db
    .selectDistinct({ itemId: inventoryConflicts.itemId })
    .from(inventoryConflicts)
    .where(eq(inventoryConflicts.status, "active"))
  if (rows.length === 0) return { created: 0, resolved: 0 }
  return recheckInventoryConflicts(rows.map((row) => row.itemId), { today })
}
