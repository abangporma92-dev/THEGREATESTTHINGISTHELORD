import test from "node:test"
import assert from "node:assert/strict"
import { getManilaToday } from "@/lib/rental-availability"
import {
  describeListingRemovalBlock,
  describePickupScheduleBlock,
  evaluatePickupConfirmation,
  isEarlyReturn,
} from "@/lib/rental-lifecycle"

test("pickup before the scheduled start date is rejected with the pickup date in Asia/Manila", () => {
  const reason = describePickupScheduleBlock({
    startDate: "2027-03-20",
    endDate: "2027-03-25",
    today: "2027-03-05",
  })

  assert.equal(
    reason,
    "This rental is scheduled for pickup on March 20, 2027. Pickup cannot be confirmed before the scheduled date.",
  )
})

test("pickup on the scheduled start date is allowed when a rentable unit is free", () => {
  const reason = evaluatePickupConfirmation({
    itemName: "Test Gown",
    startDate: "2027-03-20",
    endDate: "2027-03-25",
    today: "2027-03-20",
    inventoryCount: 1,
    damagedCount: 0,
    otherUnits: [],
  })

  assert.equal(reason, null)
})

test("pickup after the agreed end date has passed is rejected", () => {
  const reason = describePickupScheduleBlock({
    startDate: "2027-03-20",
    endDate: "2027-03-25",
    today: "2027-03-26",
  })

  assert.match(reason ?? "", /agreed rental period ended on March 25, 2027/)
  assert.match(reason ?? "", /Pickup can no longer be confirmed after the agreed end date/)
})

test("scheduled-date pickup still respects the physical inventory guard", () => {
  const reason = evaluatePickupConfirmation({
    itemName: "Test Gown",
    startDate: "2027-03-20",
    endDate: "2027-03-25",
    today: "2027-03-20",
    inventoryCount: 1,
    damagedCount: 0,
    otherUnits: [{ status: "Ongoing" }],
  })

  assert.match(reason ?? "", /Pickup is blocked/)
  assert.match(reason ?? "", /currently out with another renter/)
})

test("Manila calendar date is used for pickup decisions around UTC midnight", () => {
  assert.equal(getManilaToday(new Date("2027-03-19T15:59:59.000Z")), "2027-03-19")
  assert.equal(getManilaToday(new Date("2027-03-19T16:00:00.000Z")), "2027-03-20")
})

test("early return detection compares the actual return with the Manila end-of-day deadline", () => {
  assert.equal(isEarlyReturn(new Date("2027-03-12T04:00:00.000Z"), "2027-03-15"), true)
  assert.equal(isEarlyReturn(new Date("2027-03-15T15:59:59.000Z"), "2027-03-15"), true)
  assert.equal(isEarlyReturn(new Date("2027-03-15T16:00:00.000Z"), "2027-03-15"), false)
  assert.equal(isEarlyReturn(new Date("2027-03-16T01:00:00.000Z"), "2027-03-15"), false)
})

test("listing removal explanation counts unresolved rental commitments", () => {
  assert.equal(
    describeListingRemovalBlock(2),
    "This dress has 2 existing rental commitments. Resolve these transactions before removing the listing. You may pause new rentals in the meantime.",
  )
  assert.match(describeListingRemovalBlock(1), /1 existing rental commitment\./)
})
