import { and, eq, gte, inArray, lte, lt } from "drizzle-orm"
import { db } from "@/lib/db"
import { notifications, rentalRequests, rentalStatusHistory, storeItems } from "@/lib/db/schema"
import {
  RESERVATION_CONFLICT_STATUSES,
  addCalendarDays,
  findUnfulfillableReservations,
  getAvailableRentableUnits,
  getManilaToday,
} from "@/lib/rental-availability"
import { HELD_UNIT_STATUSES } from "@/lib/rental-lifecycle"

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

export async function syncOverdueRentals(today: string) {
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

  if (overdueRequests.length === 0) return

  const overdueItemIds = Array.from(new Set(overdueRequests.map((request) => request.itemId)))
  const [stockRows, heldRows] = await Promise.all([
    db
      .select({ id: storeItems.id, inventoryCount: storeItems.inventoryCount, damagedCount: storeItems.damagedCount })
      .from(storeItems)
      .where(inArray(storeItems.id, overdueItemIds)),
    db
      .select({ itemId: rentalRequests.itemId, status: rentalRequests.status })
      .from(rentalRequests)
      .where(and(
        inArray(rentalRequests.itemId, overdueItemIds),
        inArray(rentalRequests.status, HELD_UNIT_STATUSES),
      )),
  ])
  const stockByItem = new Map(stockRows.map((row) => [row.id, row]))
  const heldCountByItem = new Map<string, number>()
  for (const row of heldRows) {
    heldCountByItem.set(row.itemId, (heldCountByItem.get(row.itemId) ?? 0) + 1)
  }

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

    // Compare the units that are actually free right now with the overlapping reservations
    // that still need a unit. A single free unit is not enough when two reservations overlap.
    const stock = stockByItem.get(request.itemId)
    const availableUnits = stock
      ? getAvailableRentableUnits({
          inventoryCount: stock.inventoryCount,
          damagedCount: stock.damagedCount,
          heldUnits: heldCountByItem.get(request.itemId) ?? 0,
        })
      : 0

    const reservations = await db
      .select({
        id: rentalRequests.id,
        startDate: rentalRequests.startDate,
        endDate: rentalRequests.endDate,
        status: rentalRequests.status,
      })
      .from(rentalRequests)
      .where(
        and(
          eq(rentalRequests.itemId, request.itemId),
          inArray(rentalRequests.status, RESERVATION_CONFLICT_STATUSES),
          gte(rentalRequests.endDate, today),
        ),
      )

    const unfulfillable = findUnfulfillableReservations({
      availableUnits,
      reservations,
      today,
    }).filter((reservation) => reservation.id !== request.id)

    const conflictNotifications = unfulfillable.map((reservation) => {
      const demand = reservation.peakConcurrentReservations
      return {
        id: `overdue-conflict:${request.id}:${reservation.id}`,
        userId: request.ownerUserId,
        type: "rental_status" as const,
        title: "Overdue rental conflicts with an upcoming reservation",
        message: `${request.itemName} is still out with ${request.customerName} (due ${dueLabel}). ${availableUnits === 0 ? "No other rentable unit is free" : `Only ${availableUnits} rentable ${pluralize(availableUnits, "unit")} ${availableUnits === 1 ? "is" : "are"} free`}, while ${demand === 1 ? "a reservation is" : `${demand} overlapping reservations are`} scheduled for ${formatCalendarDate(reservation.startDate)}–${formatCalendarDate(reservation.endDate)}. Resolve the conflict before pickup — existing reservations were not cancelled.`,
        relatedRequestId: request.id,
      }
    })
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

export async function syncRentalLifecycle(createDueNotifications: boolean) {
  const today = getManilaToday()
  await syncOverdueRentals(today)
  if (createDueNotifications) await ensureUpcomingReturnNotifications(today)
  return today
}
