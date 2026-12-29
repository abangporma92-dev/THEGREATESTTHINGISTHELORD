import test from "node:test"
import assert from "node:assert/strict"
import {
  findUnfulfillableReservations,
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
