import test, { after } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { and, eq, like, or } from "drizzle-orm"
import { db, pool } from "@/lib/db"
import {
  inventoryAdjustments,
  inventoryConflicts,
  notifications,
  rentalMessages,
  rentalRequests,
  rentalReviews,
  rentalStatusHistory,
  storeItems,
  userProfiles,
} from "@/lib/db/schema"
import { addCalendarDays, getAvailableRentableUnits, getManilaToday } from "@/lib/rental-availability"
import { countHeldUnits, getReturnDeadline } from "@/lib/rental-lifecycle"
import { syncOverdueRentals } from "@/lib/rental-sync"
import { getRentalOverviewForUser } from "@/lib/rental-data"
import { recheckInventoryConflicts } from "@/lib/inventory-conflicts"
import {
  completeRentalClearanceOperation,
  confirmRentalPickupOperation,
  recordRentalReturnOperation,
  submitReturnInspectionOperation,
} from "@/lib/rental-operations"
import {
  deactivateOwnerStoreItem,
  describeDeactivateStoreItemFailure,
  previewStoreItemDamage,
  reportStoreItemDamage,
  saveOwnerStoreItemChanges,
} from "@/lib/store-items"

const today = getManilaToday()

type SeedStatus =
  | "Pending Approval"
  | "Approved"
  | "Ready for Pickup"
  | "Ongoing"
  | "Overdue"
  | "Returned"
  | "Clearance"
  | "Completed"
  | "Declined"
  | "Cancelled"

type SeedRequest = {
  id?: string
  status: SeedStatus
  startOffset: number
  endOffset: number
  pickedUpAt?: Date | null
  returnedAt?: Date | null
  returnDeadline?: Date
  rentableAfterInspection?: boolean | null
  damageDescription?: string
}

type SeedOptions = {
  inventoryCount?: number
  damagedCount?: number
  availability?: "Available" | "Unavailable"
  withProfile?: boolean
  storeName?: string
  itemName?: string
  requests?: SeedRequest[]
}

async function seedScenario(options: SeedOptions = {}) {
  const runId = `test-${randomUUID()}`
  const ownerUserId = `${runId}-owner`
  const storeName = options.storeName ?? `QA Store ${runId.slice(-8)}`
  const itemId = `${runId}-item`
  const itemName = options.itemName ?? "Lifecycle Test Gown"

  if (options.withProfile !== false) {
    await db.insert(userProfiles).values({
      userId: ownerUserId,
      accountType: "owner",
      phone: "+63900000000",
      storeName,
    })
  }

  await db.insert(storeItems).values({
    id: itemId,
    ownerUserId,
    name: itemName,
    description: "Isolated Phase 2A lifecycle regression fixture.",
    category: "Dress",
    storeName,
    storeLocation: "Test City",
    storeOwnerName: "QA Owner",
    imagePathname: "tests/fixture.png",
    pricePerDay: 500,
    inventoryCount: options.inventoryCount ?? 1,
    damagedCount: options.damagedCount ?? 0,
    availability: options.availability ?? "Available",
    isActive: true,
  })

  const requestIds: string[] = []
  for (const [index, request] of (options.requests ?? []).entries()) {
    const id = request.id ?? `${runId}-request-${index + 1}`
    requestIds.push(id)
    const endDate = addCalendarDays(today, request.endOffset)
    await db.insert(rentalRequests).values({
      id,
      renterUserId: `${runId}-renter-${index + 1}`,
      ownerUserId,
      itemId,
      itemName,
      storeName,
      customerName: `Customer ${index + 1}`,
      startDate: addCalendarDays(today, request.startOffset),
      endDate,
      status: request.status,
      returnDeadline: request.returnDeadline ?? getReturnDeadline(endDate),
      pickedUpAt: request.pickedUpAt ?? null,
      returnedAt: request.returnedAt ?? null,
      rentableAfterInspection: request.rentableAfterInspection ?? null,
      damageDescription: request.damageDescription ?? "",
    })
  }

  return { runId, ownerUserId, storeName, itemId, itemName, requestIds }
}

async function cleanup(runId: string) {
  await db.delete(inventoryConflicts).where(or(
    like(inventoryConflicts.ownerUserId, `${runId}%`),
    like(inventoryConflicts.itemId, `${runId}%`),
    like(inventoryConflicts.reservationId, `${runId}%`),
  ))
  await db.delete(inventoryAdjustments).where(or(
    like(inventoryAdjustments.ownerUserId, `${runId}%`),
    like(inventoryAdjustments.itemId, `${runId}%`),
  ))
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

async function loadItem(itemId: string) {
  const [item] = await db.select().from(storeItems).where(eq(storeItems.id, itemId))
  assert.ok(item, "seeded store item should exist")
  return item
}

async function loadRequest(requestId: string) {
  const [request] = await db.select().from(rentalRequests).where(eq(rentalRequests.id, requestId))
  assert.ok(request, "seeded rental request should exist")
  return request
}

async function availableUnitsFor(itemId: string) {
  const item = await loadItem(itemId)
  const rows = await db
    .select({ status: rentalRequests.status })
    .from(rentalRequests)
    .where(eq(rentalRequests.itemId, itemId))
  return getAvailableRentableUnits({
    inventoryCount: item.inventoryCount,
    damagedCount: item.damagedCount,
    heldUnits: countHeldUnits(rows),
  })
}

async function ownerConflictNotifications(ownerUserId: string) {
  return db
    .select()
    .from(notifications)
    .where(and(
      eq(notifications.userId, ownerUserId),
      eq(notifications.type, "rental_status"),
    ))
}

// ---------------------------------------------------------------------------
// PART 1 — Pickup timing restrictions
// ---------------------------------------------------------------------------

test("pickup before the scheduled start date is rejected and leaves the reservation Ready for Pickup", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [{ status: "Ready for Pickup", startOffset: 3, endOffset: 6 }],
  })
  t.after(() => cleanup(scenario.runId))

  const result = await confirmRentalPickupOperation(scenario.ownerUserId, scenario.requestIds[0])
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.match(result.error, /scheduled for pickup on/)
    assert.match(result.error, /cannot be confirmed before the scheduled date/)
  }

  const request = await loadRequest(scenario.requestIds[0])
  assert.equal(request.status, "Ready for Pickup")
  assert.equal(request.pickedUpAt, null)
})

test("pickup on the scheduled start date succeeds when inventory is available", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [{ status: "Ready for Pickup", startOffset: 0, endOffset: 2 }],
  })
  t.after(() => cleanup(scenario.runId))

  const result = await confirmRentalPickupOperation(scenario.ownerUserId, scenario.requestIds[0])
  assert.equal(result.ok, true)

  const request = await loadRequest(scenario.requestIds[0])
  assert.equal(request.status, "Ongoing")
  assert.ok(request.pickedUpAt instanceof Date)
  assert.equal(await availableUnitsFor(scenario.itemId), 0)
})

test("pickup after the agreed end date has passed is rejected", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [{ status: "Ready for Pickup", startOffset: -5, endOffset: -1 }],
  })
  t.after(() => cleanup(scenario.runId))

  const result = await confirmRentalPickupOperation(scenario.ownerUserId, scenario.requestIds[0])
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.match(result.error, /agreed rental period ended/)
    assert.match(result.error, /Pickup can no longer be confirmed after the agreed end date/)
  }

  const request = await loadRequest(scenario.requestIds[0])
  assert.equal(request.status, "Ready for Pickup")
})

test("scheduled-date pickup still preserves the physical inventory guard", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [
      { status: "Ongoing", startOffset: -1, endOffset: 2, pickedUpAt: new Date() },
      { status: "Ready for Pickup", startOffset: 0, endOffset: 1 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  const result = await confirmRentalPickupOperation(scenario.ownerUserId, scenario.requestIds[1])
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /Pickup is blocked/)

  const request = await loadRequest(scenario.requestIds[1])
  assert.equal(request.status, "Ready for Pickup")
})

// ---------------------------------------------------------------------------
// PART 2 — Early returns
// ---------------------------------------------------------------------------

test("early return is recorded, preserves original agreed dates, and does not trigger overdue notices", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [{
      status: "Ongoing",
      startOffset: -2,
      endOffset: 6,
      pickedUpAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    }],
  })
  t.after(() => cleanup(scenario.runId))

  const before = await loadRequest(scenario.requestIds[0])
  const result = await recordRentalReturnOperation(scenario.ownerUserId, before.id)
  assert.equal(result.ok, true)

  const afterReturn = await loadRequest(before.id)
  assert.equal(afterReturn.status, "Returned")
  assert.equal(afterReturn.startDate, before.startDate)
  assert.equal(afterReturn.endDate, before.endDate)
  assert.equal(afterReturn.returnDeadline?.toISOString(), before.returnDeadline?.toISOString())
  assert.ok(afterReturn.returnedAt instanceof Date)
  assert.notEqual(afterReturn.returnedAt?.toISOString(), afterReturn.startDate)

  const history = await db
    .select()
    .from(rentalStatusHistory)
    .where(eq(rentalStatusHistory.requestId, before.id))
  assert.ok(history.some((event) => /returned early/i.test(event.note ?? "") && /preserved/i.test(event.note ?? "")))

  await syncOverdueRentals(today)
  const overdueNotices = await db
    .select()
    .from(notifications)
    .where(like(notifications.id, `overdue:${before.id}:%`))
  assert.equal(overdueNotices.length, 0)
  assert.equal((await loadRequest(before.id)).status, "Returned")
})

test("early return keeps inventory held until inspection and clearance complete", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [{ status: "Ongoing", startOffset: -1, endOffset: 5, pickedUpAt: new Date() }],
  })
  t.after(() => cleanup(scenario.runId))

  const returned = await recordRentalReturnOperation(scenario.ownerUserId, scenario.requestIds[0])
  assert.equal(returned.ok, true)
  assert.equal(await availableUnitsFor(scenario.itemId), 0)

  const inspected = await submitReturnInspectionOperation(scenario.ownerUserId, scenario.requestIds[0], {
    condition: "Good",
    componentsComplete: true,
    missingComponents: "",
    damageDescription: "",
    notes: "Returned early in good condition.",
    rentable: true,
  })
  assert.equal(inspected.ok, true)
  assert.equal((await loadRequest(scenario.requestIds[0])).status, "Clearance")
  assert.equal(await availableUnitsFor(scenario.itemId), 0)

  const cleared = await completeRentalClearanceOperation(scenario.ownerUserId, scenario.requestIds[0], true)
  assert.equal(cleared.ok, true)
  assert.equal((await loadRequest(scenario.requestIds[0])).status, "Completed")
  assert.equal(await availableUnitsFor(scenario.itemId), 1)
})

test("damaged early return does not restore rentable stock after clearance", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [{ status: "Ongoing", startOffset: -1, endOffset: 5, pickedUpAt: new Date() }],
  })
  t.after(() => cleanup(scenario.runId))

  assert.equal((await recordRentalReturnOperation(scenario.ownerUserId, scenario.requestIds[0])).ok, true)
  const inspected = await submitReturnInspectionOperation(scenario.ownerUserId, scenario.requestIds[0], {
    condition: "Damaged",
    componentsComplete: true,
    missingComponents: "",
    damageDescription: "Torn hem discovered on early return.",
    notes: "",
    rentable: false,
  })
  assert.equal(inspected.ok, true)

  const cleared = await completeRentalClearanceOperation(scenario.ownerUserId, scenario.requestIds[0], true)
  assert.equal(cleared.ok, true)

  const item = await loadItem(scenario.itemId)
  assert.equal(item.damagedCount, 1)
  assert.equal(await availableUnitsFor(scenario.itemId), 0)
  const adjustments = await db
    .select()
    .from(inventoryAdjustments)
    .where(eq(inventoryAdjustments.itemId, scenario.itemId))
  assert.equal(adjustments.length, 1)
  assert.equal(adjustments[0].kind, "clearance_damage")
  assert.equal(adjustments[0].previousDamagedCount, 0)
  assert.equal(adjustments[0].newDamagedCount, 1)
})

// ---------------------------------------------------------------------------
// PART 3 — Pausing and removing listings
// ---------------------------------------------------------------------------

test("pausing a listing preserves existing reservations and active transactions", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    requests: [
      { status: "Ongoing", startOffset: -1, endOffset: 1, pickedUpAt: new Date() },
      { status: "Approved", startOffset: 3, endOffset: 5 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  const saved = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    availability: "Unavailable",
  })
  assert.deepEqual(saved, { ok: true })

  const item = await loadItem(scenario.itemId)
  assert.equal(item.availability, "Unavailable")
  assert.equal(item.isActive, true)

  const requests = await db
    .select({ id: rentalRequests.id, status: rentalRequests.status })
    .from(rentalRequests)
    .where(like(rentalRequests.id, `${scenario.runId}%`))
  const statusById = new Map(requests.map((request) => [request.id, request.status]))
  assert.equal(statusById.get(scenario.requestIds[0]), "Ongoing")
  assert.equal(statusById.get(scenario.requestIds[1]), "Approved")
})

test("removing a listing with unresolved transactions is prevented with a clear explanation", async (t) => {
  const unresolvedStatuses: SeedStatus[] = [
    "Pending Approval",
    "Approved",
    "Ready for Pickup",
    "Ongoing",
    "Overdue",
    "Returned",
    "Clearance",
  ]
  const scenario = await seedScenario({
    inventoryCount: 7,
    requests: unresolvedStatuses.map((status, index) => ({
      status,
      startOffset: index + 1,
      endOffset: index + 2,
    })),
  })
  t.after(() => cleanup(scenario.runId))

  const result = await deactivateOwnerStoreItem(scenario.ownerUserId, scenario.storeName, scenario.itemId)
  assert.equal(result.ok, false)
  if (!result.ok && result.reason === "active_commitments") {
    assert.equal(result.commitmentCount, unresolvedStatuses.length)
    assert.equal(result.requestIds.length, unresolvedStatuses.length)
    const message = describeDeactivateStoreItemFailure(result)
    assert.match(message, /This dress has 7 existing rental commitments/)
    assert.match(message, /Resolve these transactions before removing the listing/)
    assert.match(message, /You may pause new rentals in the meantime/)
  } else {
    assert.fail("removal should be blocked by unresolved rental commitments")
  }

  const item = await loadItem(scenario.itemId)
  assert.equal(item.isActive, true)
  const requests = await db
    .select({ status: rentalRequests.status })
    .from(rentalRequests)
    .where(like(rentalRequests.id, `${scenario.runId}%`))
  assert.equal(requests.length, unresolvedStatuses.length)
})

test("removing an eligible listing archives it while preserving history and reviews", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [{ status: "Completed", startOffset: -12, endOffset: -9 }],
  })
  t.after(() => cleanup(scenario.runId))

  await db.insert(rentalReviews).values({
    id: `${scenario.runId}-review`,
    requestId: scenario.requestIds[0],
    itemId: scenario.itemId,
    reviewerUserId: `${scenario.runId}-renter-1`,
    reviewerName: "Customer 1",
    reviewType: "item",
    rating: 5,
    comment: "Great dress.",
  })

  const result = await deactivateOwnerStoreItem(scenario.ownerUserId, scenario.storeName, scenario.itemId)
  assert.deepEqual(result, { ok: true })

  const item = await loadItem(scenario.itemId)
  assert.equal(item.isActive, false)
  assert.equal(item.availability, "Unavailable")

  const completed = await loadRequest(scenario.requestIds[0])
  assert.equal(completed.status, "Completed")
  const reviews = await db
    .select()
    .from(rentalReviews)
    .where(eq(rentalReviews.requestId, scenario.requestIds[0]))
  assert.equal(reviews.length, 1)

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  assert.ok(overview.requests.some((request) => request.id === scenario.requestIds[0]))
})

// ---------------------------------------------------------------------------
// PART 4 & 5 — Conflict re-checks and genuine damage reporting
// ---------------------------------------------------------------------------

function overlappingApprovedReservations(): SeedRequest[] {
  return [
    { status: "Approved", startOffset: 2, endOffset: 4 },
    { status: "Approved", startOffset: 3, endOffset: 5 },
  ]
}

test("newly damaged stock triggers an inventory conflict with required and available units", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    requests: overlappingApprovedReservations(),
  })
  t.after(() => cleanup(scenario.runId))

  const before = await recheckInventoryConflicts([scenario.itemId], { today })
  assert.deepEqual(before, { created: 0, resolved: 0 })

  const preview = await previewStoreItemDamage(scenario.ownerUserId, scenario.storeName, scenario.itemId, 1)
  assert.equal(preview.ok, true)
  if (preview.ok) {
    assert.equal(preview.preview.currentDamaged, 0)
    assert.equal(preview.preview.newDamaged, 1)
    assert.equal(preview.preview.availableBefore, 2)
    assert.equal(preview.preview.availableAfter, 1)
    assert.equal(preview.preview.affectedReservations.length, 2)
    assert.deepEqual(
      preview.preview.affectedReservations.map((reservation) => reservation.requiredUnits),
      [2, 2],
    )
  }

  const clientRequestId = randomUUID()
  const reported = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "Hem torn while preparing the dress.",
    clientRequestId,
    confirmed: true,
  })
  assert.equal(reported.ok, true)
  if (reported.ok) {
    assert.equal(reported.damagedBefore, 0)
    assert.equal(reported.damagedAfter, 1)
    assert.equal(reported.alreadyRecorded, false)
  }
  assert.equal(await availableUnitsFor(scenario.itemId), 1)

  const conflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(conflicts.length, 2)
  for (const conflict of conflicts) {
    assert.equal(conflict.requiredUnits, 2)
    assert.equal(conflict.availableUnits, 1)
  }

  const notices = await ownerConflictNotifications(scenario.ownerUserId)
  assert.equal(notices.length, 2)
  for (const notice of notices) {
    assert.ok(notice.message.includes(scenario.itemName))
    assert.match(notice.message, /Only 1 rentable unit is free/)
    assert.match(notice.message, /2 overlapping reservations/)
    assert.match(notice.message, /existing reservations were not cancelled/i)
    assert.ok(scenario.requestIds.includes(notice.relatedRequestId ?? ""))
  }

  const requests = await db
    .select({ status: rentalRequests.status })
    .from(rentalRequests)
    .where(like(rentalRequests.id, `${scenario.runId}%`))
  assert.deepEqual(requests.map((request) => request.status), ["Approved", "Approved"])

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  for (const requestId of scenario.requestIds) {
    const view = overview.requests.find((request) => request.id === requestId)
    assert.deepEqual(view?.inventoryConflict, { requiredUnits: 2, availableUnits: 1 })
  }

  // Duplicate submission protection: reusing the client request ID is idempotent.
  const duplicate = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "Hem torn while preparing the dress.",
    clientRequestId,
    confirmed: true,
  })
  assert.equal(duplicate.ok, true)
  if (duplicate.ok) assert.equal(duplicate.alreadyRecorded, true)
  assert.equal((await loadItem(scenario.itemId)).damagedCount, 1)
  const adjustments = await db
    .select()
    .from(inventoryAdjustments)
    .where(eq(inventoryAdjustments.itemId, scenario.itemId))
  assert.equal(adjustments.length, 1)
  assert.equal(adjustments[0].kind, "damage_report")
  assert.equal(adjustments[0].reason, "Hem torn while preparing the dress.")
  assert.equal(adjustments[0].reportedByUserId, scenario.ownerUserId)
})

test("damage reporting works when ordinary stock edits would reject the same shortage", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    requests: overlappingApprovedReservations(),
  })
  t.after(() => cleanup(scenario.runId))

  const stockReduction = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    inventoryCount: 1,
  })
  assert.equal(stockReduction.ok, false)
  if (!stockReduction.ok) {
    assert.equal(stockReduction.reason, "reserved_stock")
    if (stockReduction.reason === "reserved_stock") assert.equal(stockReduction.requiredUnits, 2)
  }

  const genericDamageIncrease = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    damagedCount: 1,
  })
  assert.equal(genericDamageIncrease.ok, false)
  if (!genericDamageIncrease.ok) assert.equal(genericDamageIncrease.reason, "damage_report_required")

  const reported = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "Stain discovered on the bodice.",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(reported.ok, true)

  const item = await loadItem(scenario.itemId)
  assert.equal(item.damagedCount, 1)
  assert.equal(item.inventoryCount, 2)
  const requests = await db
    .select({ status: rentalRequests.status })
    .from(rentalRequests)
    .where(like(rentalRequests.id, `${scenario.runId}%`))
  assert.deepEqual(requests.map((request) => request.status), ["Approved", "Approved"])
})

test("repeated conflict checks do not duplicate notifications", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    requests: overlappingApprovedReservations(),
  })
  t.after(() => cleanup(scenario.runId))

  const reported = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "Seam split during handling.",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(reported.ok, true)
  assert.equal((await ownerConflictNotifications(scenario.ownerUserId)).length, 2)

  const firstRepeat = await recheckInventoryConflicts([scenario.itemId], { today })
  const secondRepeat = await recheckInventoryConflicts([scenario.itemId], { today })
  assert.deepEqual(firstRepeat, { created: 0, resolved: 0 })
  assert.deepEqual(secondRepeat, { created: 0, resolved: 0 })

  const conflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(conflicts.length, 2)
  assert.equal((await ownerConflictNotifications(scenario.ownerUserId)).length, 2)
})

test("resolved conflicts disappear from active warnings and a recurring incident creates a new notification", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    requests: overlappingApprovedReservations(),
  })
  t.after(() => cleanup(scenario.runId))

  const firstReport = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "First damage incident.",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(firstReport.ok, true)
  const firstConflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(firstConflicts.length, 2)

  // Repair the damaged unit: damaged count returns to 0 and stock can cover both reservations again.
  const repaired = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    damagedCount: 0,
  })
  assert.deepEqual(repaired, { ok: true })

  const activeAfterRepair = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(activeAfterRepair.length, 0)
  const resolvedAfterRepair = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "resolved")))
  assert.equal(resolvedAfterRepair.length, 2)
  assert.ok(resolvedAfterRepair.every((conflict) => conflict.resolvedAt instanceof Date))

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  for (const requestId of scenario.requestIds) {
    assert.equal(overview.requests.find((request) => request.id === requestId)?.inventoryConflict, null)
  }
  const noticesAfterRepair = await ownerConflictNotifications(scenario.ownerUserId)
  assert.equal(noticesAfterRepair.length, 2)
  assert.ok(noticesAfterRepair.every((notice) => notice.read))

  // A genuinely new shortage incident must notify again with new conflict/notification IDs.
  const secondReport = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "Second damage incident after repair.",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(secondReport.ok, true)

  const activeAfterRecurrence = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(activeAfterRecurrence.length, 2)
  const firstIds = new Set(firstConflicts.map((conflict) => conflict.id))
  assert.ok(activeAfterRecurrence.every((conflict) => !firstIds.has(conflict.id)))
  assert.equal((await ownerConflictNotifications(scenario.ownerUserId)).length, 4)
})

// ---------------------------------------------------------------------------
// Regression — date-aware inventory conflict availability
// ---------------------------------------------------------------------------

test("ongoing rental that ends before a later reservation does not raise a false shortage warning", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [
      { status: "Ongoing", startOffset: 0, endOffset: 4, pickedUpAt: new Date() },
      { status: "Approved", startOffset: 19, endOffset: 24 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  const result = await recheckInventoryConflicts([scenario.itemId], { today })
  assert.deepEqual(result, { created: 0, resolved: 0 })

  const conflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(eq(inventoryConflicts.itemId, scenario.itemId))
  assert.equal(conflicts.length, 0)
  assert.equal((await ownerConflictNotifications(scenario.ownerUserId)).length, 0)

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  const reservation = overview.requests.find((request) => request.id === scenario.requestIds[1])
  assert.equal(reservation?.inventoryConflict, null)
  assert.equal(reservation?.scheduleConflict, null)

  const ongoing = await loadRequest(scenario.requestIds[0])
  assert.equal(ongoing.status, "Ongoing")
})

test("ongoing rental overlapping a reservation still warns and protects the pickup guard", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 1,
    requests: [
      { status: "Ongoing", startOffset: 0, endOffset: 4, pickedUpAt: new Date() },
      { status: "Approved", startOffset: 2, endOffset: 6 },
    ],
  })
  t.after(() => cleanup(scenario.runId))

  const result = await recheckInventoryConflicts([scenario.itemId], { today })
  assert.deepEqual(result, { created: 1, resolved: 0 })

  const conflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].reservationId, scenario.requestIds[1])
  assert.equal(conflicts[0].requiredUnits, 1)
  assert.equal(conflicts[0].availableUnits, 0)

  const overview = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  const reservation = overview.requests.find((request) => request.id === scenario.requestIds[1])
  assert.deepEqual(reservation?.inventoryConflict, { requiredUnits: 1, availableUnits: 0 })
})

// ---------------------------------------------------------------------------
// Regression — partial repair of damaged stock
// ---------------------------------------------------------------------------

test("partial repair is accepted, updates the shortage warning, and records repair history", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    damagedCount: 2,
    requests: overlappingApprovedReservations(),
  })
  t.after(() => cleanup(scenario.runId))

  const initial = await recheckInventoryConflicts([scenario.itemId], { today })
  assert.deepEqual(initial, { created: 2, resolved: 0 })
  const initialConflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(initialConflicts.length, 2)
  for (const conflict of initialConflicts) {
    assert.equal(conflict.requiredUnits, 2)
    assert.equal(conflict.availableUnits, 0)
  }
  assert.equal(await availableUnitsFor(scenario.itemId), 0)

  // Ordinary stock reductions remain blocked, including when submitted together with a repair.
  const blockedReduction = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    inventoryCount: 1,
  })
  assert.equal(blockedReduction.ok, false)
  if (!blockedReduction.ok && blockedReduction.reason === "reserved_stock") {
    assert.equal(blockedReduction.requiredUnits, 2)
  } else {
    assert.fail("stock reduction below damaged stock should be rejected")
  }
  const blockedCombined = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    inventoryCount: 1,
    damagedCount: 1,
  })
  assert.equal(blockedCombined.ok, false)
  if (!blockedCombined.ok && blockedCombined.reason === "reserved_stock") {
    assert.equal(blockedCombined.requiredUnits, 3)
  } else {
    assert.fail("stock reduction combined with a repair should still be rejected")
  }
  const unchanged = await loadItem(scenario.itemId)
  assert.equal(unchanged.inventoryCount, 2)
  assert.equal(unchanged.damagedCount, 2)

  const firstRepair = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    damagedCount: 1,
  })
  assert.deepEqual(firstRepair, { ok: true })

  const afterFirst = await loadItem(scenario.itemId)
  assert.equal(afterFirst.inventoryCount, 2)
  assert.equal(afterFirst.damagedCount, 1)
  assert.equal(await availableUnitsFor(scenario.itemId), 1)

  const requestsAfterFirst = await db
    .select({ id: rentalRequests.id, status: rentalRequests.status })
    .from(rentalRequests)
    .where(like(rentalRequests.id, `${scenario.runId}%`))
  assert.deepEqual(
    requestsAfterFirst.sort((a, b) => a.id.localeCompare(b.id)),
    scenario.requestIds.map((id) => ({ id, status: "Approved" })).sort((a, b) => a.id.localeCompare(b.id)),
  )

  const activeAfterFirst = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(activeAfterFirst.length, 2)
  for (const conflict of activeAfterFirst) {
    assert.equal(conflict.requiredUnits, 2)
    assert.equal(conflict.availableUnits, 1)
  }

  const notices = await ownerConflictNotifications(scenario.ownerUserId)
  assert.equal(notices.length, 2)
  for (const notice of notices) {
    assert.match(notice.message, /Only 1 rentable unit is free/)
    assert.match(notice.message, /2 overlapping reservations/)
  }

  const overviewAfterFirst = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  for (const requestId of scenario.requestIds) {
    const view = overviewAfterFirst.requests.find((request) => request.id === requestId)
    assert.deepEqual(view?.inventoryConflict, { requiredUnits: 2, availableUnits: 1 })
  }

  const adjustmentsAfterFirst = await db
    .select()
    .from(inventoryAdjustments)
    .where(eq(inventoryAdjustments.itemId, scenario.itemId))
  assert.equal(adjustmentsAfterFirst.length, 1)
  assert.equal(adjustmentsAfterFirst[0].kind, "repair")
  assert.equal(adjustmentsAfterFirst[0].previousDamagedCount, 2)
  assert.equal(adjustmentsAfterFirst[0].newDamagedCount, 1)
  assert.equal(adjustmentsAfterFirst[0].previousInventoryCount, 2)
  assert.equal(adjustmentsAfterFirst[0].newInventoryCount, 2)
  assert.equal(adjustmentsAfterFirst[0].reportedByUserId, scenario.ownerUserId)
  assert.ok(adjustmentsAfterFirst[0].reason.trim().length >= 2)

  // New damage still has to go through the damage report confirmation flow.
  const damageIncrease = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    damagedCount: 2,
  })
  assert.equal(damageIncrease.ok, false)
  if (!damageIncrease.ok) assert.equal(damageIncrease.reason, "damage_report_required")

  const secondRepair = await saveOwnerStoreItemChanges(scenario.ownerUserId, scenario.storeName, scenario.itemId, {
    damagedCount: 0,
  })
  assert.deepEqual(secondRepair, { ok: true })

  const afterSecond = await loadItem(scenario.itemId)
  assert.equal(afterSecond.inventoryCount, 2)
  assert.equal(afterSecond.damagedCount, 0)
  assert.equal(await availableUnitsFor(scenario.itemId), 2)

  const activeAfterSecond = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "active")))
  assert.equal(activeAfterSecond.length, 0)
  const resolvedAfterSecond = await db
    .select()
    .from(inventoryConflicts)
    .where(and(eq(inventoryConflicts.itemId, scenario.itemId), eq(inventoryConflicts.status, "resolved")))
  assert.equal(resolvedAfterSecond.length, 2)

  const overviewAfterSecond = await getRentalOverviewForUser(scenario.ownerUserId, { createDueNotifications: false })
  for (const requestId of scenario.requestIds) {
    assert.equal(overviewAfterSecond.requests.find((request) => request.id === requestId)?.inventoryConflict, null)
  }
  const noticesAfterSecond = await ownerConflictNotifications(scenario.ownerUserId)
  assert.equal(noticesAfterSecond.length, 2)
  assert.ok(noticesAfterSecond.every((notice) => notice.read))

  const adjustmentsAfterSecond = await db
    .select()
    .from(inventoryAdjustments)
    .where(eq(inventoryAdjustments.itemId, scenario.itemId))
  assert.equal(adjustmentsAfterSecond.length, 2)
  assert.ok(adjustmentsAfterSecond.every((adjustment) => adjustment.kind === "repair"))
  assert.ok(adjustmentsAfterSecond.some((adjustment) => adjustment.previousDamagedCount === 1 && adjustment.newDamagedCount === 0))
})

// ---------------------------------------------------------------------------
// Authorization and failure atomicity
// ---------------------------------------------------------------------------

test("unauthorized accounts cannot alter another owner's inventory", async (t) => {
  const victim = await seedScenario({
    inventoryCount: 2,
    itemName: "Victim Gown",
    requests: overlappingApprovedReservations(),
  })
  const attacker = await seedScenario({ inventoryCount: 1, itemName: "Attacker Gown" })
  t.after(() => cleanup(victim.runId))
  t.after(() => cleanup(attacker.runId))

  const damageAttempt = await reportStoreItemDamage(attacker.ownerUserId, attacker.storeName, {
    itemId: victim.itemId,
    units: 1,
    reason: "Unauthorized report.",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(damageAttempt.ok, false)

  const wrongStoreAttempt = await reportStoreItemDamage(attacker.ownerUserId, victim.storeName, {
    itemId: victim.itemId,
    units: 1,
    reason: "Unauthorized report.",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(wrongStoreAttempt.ok, false)
  if (!wrongStoreAttempt.ok) assert.match(wrongStoreAttempt.error, /Only the owner of this shop/)

  const removalAttempt = await deactivateOwnerStoreItem(attacker.ownerUserId, attacker.storeName, victim.itemId)
  assert.equal(removalAttempt.ok, false)
  if (!removalAttempt.ok) assert.equal(removalAttempt.reason, "not_found")

  const editAttempt = await saveOwnerStoreItemChanges(attacker.ownerUserId, attacker.storeName, victim.itemId, {
    pricePerDay: 900,
  })
  assert.equal(editAttempt.ok, false)

  const victimItem = await loadItem(victim.itemId)
  assert.equal(victimItem.damagedCount, 0)
  assert.equal(victimItem.pricePerDay, 500)
  assert.equal(victimItem.isActive, true)
  const adjustments = await db
    .select()
    .from(inventoryAdjustments)
    .where(eq(inventoryAdjustments.itemId, victim.itemId))
  assert.equal(adjustments.length, 0)
  const conflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(eq(inventoryConflicts.itemId, victim.itemId))
  assert.equal(conflicts.length, 0)
})

test("failed operations do not leave partially updated records", async (t) => {
  const scenario = await seedScenario({
    inventoryCount: 2,
    requests: overlappingApprovedReservations(),
  })
  t.after(() => cleanup(scenario.runId))

  const excessiveDamage = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 5,
    reason: "Too many damaged units.",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(excessiveDamage.ok, false)
  if (!excessiveDamage.ok) assert.match(excessiveDamage.error, /has only 2 rentable units/)

  const item = await loadItem(scenario.itemId)
  assert.equal(item.damagedCount, 0)
  const adjustments = await db
    .select()
    .from(inventoryAdjustments)
    .where(eq(inventoryAdjustments.itemId, scenario.itemId))
  assert.equal(adjustments.length, 0)
  const activeConflicts = await db
    .select()
    .from(inventoryConflicts)
    .where(eq(inventoryConflicts.itemId, scenario.itemId))
  assert.equal(activeConflicts.length, 0)

  const unconfirmed = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "Not confirmed yet.",
    clientRequestId: randomUUID(),
    confirmed: false,
  })
  assert.equal(unconfirmed.ok, false)
  if (!unconfirmed.ok) assert.match(unconfirmed.error, /Confirm the damage report/)
  assert.equal((await loadItem(scenario.itemId)).damagedCount, 0)

  const missingReason = await reportStoreItemDamage(scenario.ownerUserId, scenario.storeName, {
    itemId: scenario.itemId,
    units: 1,
    reason: "",
    clientRequestId: randomUUID(),
    confirmed: true,
  })
  assert.equal(missingReason.ok, false)
  assert.equal((await loadItem(scenario.itemId)).damagedCount, 0)
  const adjustmentsAfter = await db
    .select()
    .from(inventoryAdjustments)
    .where(eq(inventoryAdjustments.itemId, scenario.itemId))
  assert.equal(adjustmentsAfter.length, 0)
})

after(async () => {
  await pool.end()
})
