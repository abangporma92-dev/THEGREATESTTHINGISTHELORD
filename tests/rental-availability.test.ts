import test from "node:test"
import assert from "node:assert/strict"
import {
  findUnfulfillableReservations,
  findUnfulfillableReservationsForInventory,
  getAvailableRentableUnits,
  maximumConcurrentRentals,
  requiredUnitsForBooking,
  type ReservationCommitment,
} from "@/lib/rental-availability"
import { describePickupInventoryBlock } from "@/lib/rental-lifecycle"

const today = "2026-12-29"

function reservation(
  id: string,
  startDate: string,
  endDate: string,
  status = "Approved",
): ReservationCommitment {
  return { id, startDate, endDate, status }
}

test("getAvailableRentableUnits subtracts damaged and physically held units", () => {
  assert.equal(getAvailableRentableUnits({ inventoryCount: 2, damagedCount: 0, heldUnits: 1 }), 1)
  assert.equal(getAvailableRentableUnits({ inventoryCount: 2, damagedCount: 1, heldUnits: 1 }), 0)
  assert.equal(getAvailableRentableUnits({ inventoryCount: 2, damagedCount: 5, heldUnits: 0 }), 0)
  assert.equal(getAvailableRentableUnits({ inventoryCount: 2, damagedCount: 0, heldUnits: 4 }), 0)
})

test("one free unit is not enough for two overlapping approved reservations", () => {
  const result = findUnfulfillableReservations({
    availableUnits: 1,
    reservations: [
      reservation("b", "2026-12-31", "2027-01-02", "Approved"),
      reservation("c", "2027-01-01", "2027-01-03", "Ready for Pickup"),
    ],
    today,
  })

  assert.deepEqual(result.map((item) => item.id), ["b", "c"])
  assert.deepEqual(result.map((item) => item.peakConcurrentReservations), [2, 2])
})

test("two free units accommodate two overlapping reservations", () => {
  const result = findUnfulfillableReservations({
    availableUnits: 2,
    reservations: [
      reservation("b", "2026-12-31", "2027-01-02"),
      reservation("c", "2027-01-01", "2027-01-03", "Ready for Pickup"),
    ],
    today,
  })

  assert.deepEqual(result, [])
})

test("non-overlapping reservations do not trigger conflict warnings", () => {
  const result = findUnfulfillableReservations({
    availableUnits: 1,
    reservations: [
      reservation("b", "2026-12-31", "2027-01-02"),
      reservation("c", "2027-01-10", "2027-01-12"),
    ],
    today,
  })

  assert.deepEqual(result, [])
})

test("a single reservation conflicts only when no rentable unit is free", () => {
  const reservations = [reservation("b", "2026-12-31", "2027-01-02", "Ready for Pickup")]

  assert.deepEqual(
    findUnfulfillableReservations({ availableUnits: 1, reservations, today }).map((item) => item.id),
    [],
  )
  assert.deepEqual(
    findUnfulfillableReservations({ availableUnits: 0, reservations, today }).map((item) => item.id),
    ["b"],
  )
})

test("only upcoming approved and ready-for-pickup reservations count", () => {
  const result = findUnfulfillableReservations({
    availableUnits: 0,
    reservations: [
      reservation("approved", "2026-12-31", "2027-01-02", "Approved"),
      reservation("ready", "2026-12-31", "2027-01-02", "Ready for Pickup"),
      reservation("pending", "2026-12-31", "2027-01-02", "Pending Approval"),
      reservation("cancelled", "2026-12-31", "2027-01-02", "Cancelled"),
      reservation("expired", "2026-12-20", "2026-12-28", "Approved"),
    ],
    today,
  })

  assert.deepEqual(result.map((item) => item.id), ["approved", "ready"])
})

test("a reservation is not flagged for conflicts that fall outside its own period", () => {
  // X, Y and Z overbook Jan 3–4, but R (Jan 2 only) could still be served with two units.
  const result = findUnfulfillableReservations({
    availableUnits: 2,
    reservations: [
      reservation("r", "2027-01-02", "2027-01-02"),
      reservation("x", "2027-01-01", "2027-01-10"),
      reservation("y", "2027-01-03", "2027-01-04"),
      reservation("z", "2027-01-03", "2027-01-04"),
    ],
    today,
  })

  assert.deepEqual(result.map((item) => item.id).sort(), ["x", "y", "z"])
})

test("overdue unit plus approved reservations still requires one more unit for each overlapping booking", () => {
  const commitments = [
    { status: "Overdue", startDate: "2026-12-26", endDate: "2026-12-28" },
    { status: "Approved", startDate: "2026-12-31", endDate: "2027-01-02" },
    { status: "Ready for Pickup", startDate: "2027-01-01", endDate: "2027-01-03" },
  ]

  const required = requiredUnitsForBooking(
    commitments,
    { startDate: "2027-01-01", endDate: "2027-01-04" },
    today,
  )

  assert.equal(required, 4)
  assert.equal(maximumConcurrentRentals([
    { startDate: "2026-12-31", endDate: "2027-01-02" },
    { startDate: "2027-01-01", endDate: "2027-01-03" },
  ]), 2)
})

test("ongoing rental that ends before a later reservation does not create a false shortage", () => {
  // March 1, 2027: one gown is ongoing March 1–5; a reservation is scheduled March 20–25.
  const result = findUnfulfillableReservationsForInventory({
    inventoryCount: 1,
    damagedCount: 0,
    heldCommitments: [{ status: "Ongoing", startDate: "2027-03-01", endDate: "2027-03-05" }],
    reservations: [reservation("later", "2027-03-20", "2027-03-25")],
    today: "2027-03-01",
  })

  assert.deepEqual(result, [])
})

test("ongoing rental still counts against reservations whose dates overlap it", () => {
  const result = findUnfulfillableReservationsForInventory({
    inventoryCount: 1,
    damagedCount: 0,
    heldCommitments: [{ status: "Ongoing", startDate: "2027-03-01", endDate: "2027-03-05" }],
    reservations: [reservation("overlap", "2027-03-04", "2027-03-08")],
    today: "2027-03-01",
  })

  assert.deepEqual(
    result.map((item) => ({
      id: item.id,
      peakConcurrentReservations: item.peakConcurrentReservations,
      availableUnits: item.availableUnits,
    })),
    [{ id: "overlap", peakConcurrentReservations: 1, availableUnits: 0 }],
  )
})

test("overdue rentals with unknown return dates remain protected for future reservations", () => {
  const result = findUnfulfillableReservationsForInventory({
    inventoryCount: 1,
    damagedCount: 0,
    heldCommitments: [{ status: "Overdue", startDate: "2027-02-25", endDate: "2027-03-01" }],
    reservations: [reservation("future", "2027-03-20", "2027-03-25")],
    today: "2027-03-01",
  })

  assert.deepEqual(
    result.map((item) => ({ id: item.id, availableUnits: item.availableUnits })),
    [{ id: "future", availableUnits: 0 }],
  )
})

test("damaged and uncleared inventory keep protecting the dates they cover", () => {
  const result = findUnfulfillableReservationsForInventory({
    inventoryCount: 2,
    damagedCount: 1,
    heldCommitments: [{ status: "Clearance", startDate: "2027-02-25", endDate: "2027-03-02" }],
    reservations: [reservation("early", "2027-03-01", "2027-03-03")],
    today: "2027-03-01",
  })

  assert.deepEqual(
    result.map((item) => ({ id: item.id, availableUnits: item.availableUnits })),
    [{ id: "early", availableUnits: 0 }],
  )
})

test("availability is evaluated per day instead of comparing overall peak demand with the lowest day", () => {
  // March 4–5: one unit is out, but only one reservation needs it. March 6–8: both units are
  // free and both reservations can be served. The peak (2) exceeds the minimum availability (1)
  // only on different dates, so neither reservation should be flagged.
  const result = findUnfulfillableReservationsForInventory({
    inventoryCount: 2,
    damagedCount: 0,
    heldCommitments: [{ status: "Ongoing", startDate: "2027-03-01", endDate: "2027-03-05" }],
    reservations: [
      reservation("span", "2027-03-04", "2027-03-08"),
      reservation("late", "2027-03-06", "2027-03-08"),
    ],
    today: "2027-03-01",
  })

  assert.deepEqual(result, [])
})

test("genuinely overlapping reservations over damaged stock still produce warnings", () => {
  const result = findUnfulfillableReservationsForInventory({
    inventoryCount: 2,
    damagedCount: 1,
    heldCommitments: [],
    reservations: [
      reservation("first", "2027-03-20", "2027-03-25"),
      reservation("second", "2027-03-23", "2027-03-27"),
    ],
    today: "2027-03-01",
  })

  assert.deepEqual(
    result.map((item) => ({
      id: item.id,
      peakConcurrentReservations: item.peakConcurrentReservations,
      availableUnits: item.availableUnits,
    })),
    [
      { id: "first", peakConcurrentReservations: 2, availableUnits: 1 },
      { id: "second", peakConcurrentReservations: 2, availableUnits: 1 },
    ],
  )
})

test("pickup guard stays closed for a second overlapping reservation while an overdue unit is held", () => {
  const inventory = { itemName: "Test Gown", inventoryCount: 2, damagedCount: 0 }
  const overdueUnit = { status: "Overdue" }

  // One unit is still free while only A's overdue unit is held, so B may be collected.
  assert.equal(
    describePickupInventoryBlock({ ...inventory, otherUnits: [overdueUnit] }),
    null,
  )

  // After B is collected, both units are held and C's pickup must be blocked.
  const blocked = describePickupInventoryBlock({
    ...inventory,
    otherUnits: [overdueUnit, { status: "Ongoing" }],
  })
  assert.match(blocked ?? "", /Pickup is blocked/)
  assert.match(blocked ?? "", /overdue rental is still holding stock/)
})
