import test, { after } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { and, eq, like, or } from "drizzle-orm"
import { db, pool } from "@/lib/db"
import {
  dressUnits,
  userProfiles,
  notifications,
  rentalMessages,
  rentalRequests,
  rentalReviews,
  rentalStatusHistory,
  storeItems,
} from "@/lib/db/schema"
import { addCalendarDays, getManilaToday } from "@/lib/rental-availability"
import { syncOverdueRentals } from "@/lib/rental-sync"
import { mutateOwnerUnit } from "@/lib/dress-units"
import { getRentalOverviewForUser } from "@/lib/rental-data"

const today = getManilaToday()

type ReservationStatus = "Approved" | "Ready for Pickup"

type ScenarioInput = {
  inventoryCount: number
  damagedCount?: number
  reservations: Array<{ status: ReservationStatus; startOffset: number; endOffset: number }>
}

async function seedScenario(input: ScenarioInput) {
  const runId = `test-${randomUUID()}`
  const ownerUserId = `${runId}-owner`
  const itemId = `${runId}-item`
  const overdueId = `${runId}-overdue`

  await db.insert(userProfiles).values({ userId: ownerUserId, accountType: "owner", phone: "+63900000000", storeName: "QA Test Store" })
  await db.insert(storeItems).values({
    id: itemId,
    ownerUserId,
    name: "Conflict Test Gown",
    description: "Isolated inventory conflict regression fixture.",
    category: "Dress",
    storeName: "QA Test Store",
    storeLocation: "Test City",
    storeOwnerName: "QA Owner",
    imagePathname: "tests/fixture.png",
    pricePerDay: 500,
    inventoryCount: input.inventoryCount,
    damagedCount: input.damagedCount ?? 0,
    availability: "Available",
    isActive: true,
  })

  const [unit] = await db.select().from(dressUnits).where(and(eq(dressUnits.itemId,itemId),eq(dressUnits.status,"available"))).limit(1)
  if (unit) await db.update(dressUnits).set({status:"held"}).where(eq(dressUnits.id,unit.id))
  await db.insert(rentalRequests).values({
    unitId: unit?.id ?? null,
    id: overdueId,
    renterUserId: `${runId}-renter-a`,
    ownerUserId,
    itemId,
    itemName: "Conflict Test Gown",
    storeName: "QA Test Store",
    customerName: "Customer A",
    startDate: addCalendarDays(today, -3),
    endDate: addCalendarDays(today, -1),
    status: "Ongoing",
    returnDeadline: new Date(Date.now() - 60 * 60 * 1000),
  })

  const reservationIds: string[] = []
  for (const [index, reservation] of input.reservations.entries()) {
    const id = `${runId}-reservation-${index + 1}`
    reservationIds.push(id)
    await db.insert(rentalRequests).values({
      id,
      renterUserId: `${runId}-renter-${index + 2}`,
      ownerUserId,
      itemId,
      itemName: "Conflict Test Gown",
      storeName: "QA Test Store",
      customerName: `Customer ${index + 2}`,
      startDate: addCalendarDays(today, reservation.startOffset),
      endDate: addCalendarDays(today, reservation.endOffset),
      status: reservation.status,
    })
  }

  return { runId, ownerUserId, itemId, overdueId, reservationIds }
}

async function cleanup(runId: string) {
  await db.delete(notifications).where(
    or(like(notifications.userId, `${runId}%`), like(notifications.id, `%${runId}%`)),
  )
  await db.delete(rentalReviews).where(like(rentalReviews.requestId, `${runId}%`))
  await db.delete(rentalMessages).where(like(rentalMessages.requestId, `${runId}%`))
  await db.delete(rentalStatusHistory).where(like(rentalStatusHistory.requestId, `${runId}%`))
  await db.delete(rentalRequests).where(like(rentalRequests.id, `${runId}%`))
  await db.delete(storeItems).where(like(storeItems.id, `${runId}%`))
  await db.delete(userProfiles).where(like(userProfiles.userId, `${runId}%`))
}

async function conflictNotificationsFor(overdueId: string) {
  return db
    .select()
    .from(notifications)
    .where(and(
      eq(notifications.type, "rental_status"),
      like(notifications.id, `overdue-conflict:${overdueId}:%`),
    ))
}

async function requestStatuses(runId: string) {
  const rows = await db
    .select({ id: rentalRequests.id, status: rentalRequests.status })
    .from(rentalRequests)
    .where(like(rentalRequests.id, `${runId}%`))
  return new Map(rows.map((row) => [row.id, row.status]))
}

test("2 units, 1 overdue, 2 overlapping approved/ready reservations: warns once per affected reservation", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    reservations: [
      { status: "Approved", startOffset: 2, endOffset: 4 },
      { status: "Ready for Pickup", startOffset: 3, endOffset: 5 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  await syncOverdueRentals(today)

  const statuses = await requestStatuses(scenario.runId)
  assert.equal(statuses.get(scenario.overdueId), "Overdue")
  assert.equal(statuses.get(scenario.reservationIds[0]), "Approved")
  assert.equal(statuses.get(scenario.reservationIds[1]), "Ready for Pickup")

  const notes = await conflictNotificationsFor(scenario.overdueId)
  assert.deepEqual(
    notes.map((note) => note.id).sort(),
    scenario.reservationIds.map((id) => `overdue-conflict:${scenario.overdueId}:${id}`).sort(),
  )
  for (const note of notes) {
    assert.equal(note.userId, scenario.ownerUserId)
    assert.equal(note.relatedRequestId, scenario.overdueId)
    assert.match(note.message, /Only 1 rentable unit is free/)
    assert.match(note.message, /2 overlapping reservations/)
    assert.match(note.message, /existing reservations were not cancelled/i)
  }

  await syncOverdueRentals(today)
  assert.equal((await conflictNotificationsFor(scenario.overdueId)).length, 2)

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  const overdueView = overview.requests.find((request) => request.id === scenario.overdueId)
  assert.ok(overdueView?.scheduleConflict)
  assert.match(overdueView.scheduleConflict ?? "", /Approved/)
})

test("2 units, 1 overdue, 1 reservation: one free unit is sufficient and no warning is created", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    reservations: [{ status: "Approved", startOffset: 2, endOffset: 4 }],
  })
  t.after(() => cleanup(scenario.runId))

  await syncOverdueRentals(today)

  assert.equal((await requestStatuses(scenario.runId)).get(scenario.overdueId), "Overdue")
  assert.equal((await conflictNotificationsFor(scenario.overdueId)).length, 0)

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  const overdueView = overview.requests.find((request) => request.id === scenario.overdueId)
  assert.equal(overdueView?.scheduleConflict, null)
})

test("2 units, 1 overdue, 2 non-overlapping reservations: no warning is created", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    reservations: [
      { status: "Approved", startOffset: 2, endOffset: 3 },
      { status: "Ready for Pickup", startOffset: 6, endOffset: 8 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  await syncOverdueRentals(today)

  assert.equal((await conflictNotificationsFor(scenario.overdueId)).length, 0)
  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  assert.equal(
    overview.requests.find((request) => request.id === scenario.overdueId)?.scheduleConflict,
    null,
  )
})

test("2 units, 1 damaged, 1 overdue: a single reservation conflicts because zero units are free", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    damagedCount: 1,
    reservations: [{ status: "Ready for Pickup", startOffset: 2, endOffset: 4 }],
  })
  t.after(() => cleanup(scenario.runId))

  await syncOverdueRentals(today)

  const notes = await conflictNotificationsFor(scenario.overdueId)
  assert.equal(notes.length, 1)
  assert.match(notes[0].message, /No other rentable unit is free/)
  assert.match(notes[0].message, /a reservation is scheduled/)

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  const reservationView = overview.requests.find((request) => request.id === scenario.reservationIds[0])
  assert.ok(reservationView?.pickupBlockedReason)
})

test("3 units, 1 overdue, 2 overlapping reservations: sufficient inventory clears conflicts and allows pickup", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 3,
    reservations: [
      { status: "Approved", startOffset: 2, endOffset: 4 },
      { status: "Ready for Pickup", startOffset: 3, endOffset: 5 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  await syncOverdueRentals(today)

  assert.equal((await conflictNotificationsFor(scenario.overdueId)).length, 0)

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  assert.equal(overview.requests.find((request) => request.id === scenario.overdueId)?.scheduleConflict, null)
  assert.equal(
    overview.requests.find((request) => request.id === scenario.reservationIds[1])?.pickupBlockedReason,
    null,
  )
})

test("existing conflict clears once stock is raised, and pickup stays blocked until a unit is actually free", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    reservations: [
      { status: "Approved", startOffset: 2, endOffset: 4 },
      { status: "Ready for Pickup", startOffset: 3, endOffset: 5 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  await syncOverdueRentals(today)
  assert.equal((await conflictNotificationsFor(scenario.overdueId)).length, 2)

  const beforeStock = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  assert.ok(beforeStock.requests.find((request) => request.id === scenario.overdueId)?.scheduleConflict)

  assert.equal((await mutateOwnerUnit(scenario.ownerUserId,{itemId:scenario.itemId,action:"add",unitId:"",requestId:"",quantity:1,confirmed:true,reason:"Fixture stock increase",clientId:randomUUID()})).ok,true)
  const afterStock = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  assert.equal(afterStock.requests.find((request) => request.id === scenario.overdueId)?.scheduleConflict, null)
  assert.equal(afterStock.requests.find((request) => request.id === scenario.reservationIds[1])?.pickupBlockedReason, null)
})

test("returning and clearing the overdue unit unblocks the remaining reservation", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    reservations: [
      { status: "Approved", startOffset: 2, endOffset: 4 },
      { status: "Ready for Pickup", startOffset: 3, endOffset: 5 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  await syncOverdueRentals(today)

  // Simulate reservation #1 collecting the one free unit while A is still overdue.
  const [free] = await db.select().from(dressUnits).where(and(eq(dressUnits.itemId,scenario.itemId),eq(dressUnits.status,"available"))).limit(1)
  await db.update(dressUnits).set({status:"held"}).where(eq(dressUnits.id, free.id))
  await db
    .update(rentalRequests)
    .set({ status: "Ongoing", unitId: free.id, pickedUpAt: new Date() })
    .where(eq(rentalRequests.id, scenario.reservationIds[0]))

  const whileHeld = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  assert.match(
    whileHeld.requests.find((request) => request.id === scenario.reservationIds[1])?.pickupBlockedReason ?? "",
    /Pickup is blocked/,
  )

  // A's unit is returned, inspected, cleared and completed: it returns to rentable stock.
  const [old] = await db.select({unitId:rentalRequests.unitId}).from(rentalRequests).where(eq(rentalRequests.id,scenario.overdueId))
  await db.update(dressUnits).set({status:"available"}).where(eq(dressUnits.id,old.unitId!))
  await db
    .update(rentalRequests)
    .set({ status: "Completed", completedAt: new Date() })
    .where(eq(rentalRequests.id, scenario.overdueId))

  const afterClearance = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  assert.equal(afterClearance.requests.find((request) => request.id === scenario.overdueId)?.scheduleConflict, null)
  assert.equal(
    afterClearance.requests.find((request) => request.id === scenario.reservationIds[1])?.pickupBlockedReason,
    null,
  )
})

after(async () => {
  await pool.end()
})
