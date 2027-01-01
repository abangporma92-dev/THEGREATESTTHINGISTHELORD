import { and, eq, gte, lte, lt } from "drizzle-orm"
import { db } from "@/lib/db"
import { notifications, rentalRequests, rentalStatusHistory } from "@/lib/db/schema"
import { addCalendarDays, getManilaToday } from "@/lib/rental-availability"
import { recheckActiveInventoryConflicts, recheckInventoryConflicts } from "@/lib/inventory-conflicts"

function formatCalendarDate(date: string) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${date}T12:00:00.000Z`))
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
  }

  // The newly overdue units change what is rentable right now; re-evaluate every affected
  // approved / ready-for-pickup reservation through the shared conflict calculation.
  await recheckInventoryConflicts(overdueItemIds, { today })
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
  // Clear warnings for reservations whose shortage disappeared (for example, dates passed,
  // a unit was repaired, or a rental was completed) even without a new owner action.
  await recheckActiveInventoryConflicts(today)
  if (createDueNotifications) await ensureUpcomingReturnNotifications(today)
  return today
}
