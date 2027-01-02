import test from "node:test"
import assert from "node:assert/strict"
import { nextUnitCondition, clearanceUnitStatus, countPhysicalUnits } from "../lib/dress-unit-rules"

test("held and retired units cannot be modified by general owner condition controls", () => {
  for (const action of ["damage","repair","cleaning","cleaned","retire"] as const) {
    assert.equal(nextUnitCondition("held", action), null)
    assert.equal(nextUnitCondition("retired", action), null)
  }
})
test("only an actually damaged or cleaning unit can be restored by its matching action", () => {
  assert.equal(nextUnitCondition("damaged", "repair"), "available")
  assert.equal(nextUnitCondition("cleaning","cleaned"), "available")
  assert.equal(nextUnitCondition("damaged","cleaned"), null)
  assert.equal(nextUnitCondition("available","repair"),null)
})
test("cleaning and damaged stock are both unavailable, held units counted separately, retired excluded", () => {
  assert.deepEqual(countPhysicalUnits(["available","held","damaged","cleaning","retired"].map(status=>({status:status as Parameters<typeof countPhysicalUnits>[0][number]["status"]}))), {inventoryCount:4,damagedCount:2})
  assert.equal(clearanceUnitStatus(false,true),"cleaning")
  assert.equal(clearanceUnitStatus(false,false),"damaged")
  assert.equal(clearanceUnitStatus(true,false),"available")
})

import { verifyPreviewBackend } from "../lib/backend-environment"
test("preview cannot silently use inherited production credentials or mix auth and database branches", () => {
  const good = { VERCEL_ENV:"preview",PREVIEW_NEON_ENDPOINT_ID:"ep-safe-test",DATABASE_URL:"postgresql://test:test@ep-safe-test-pooler.example.aws.neon.tech/neondb",NEON_AUTH_BASE_URL:"https://ep-safe-test.neonauth.example.aws.neon.tech/neondb/auth" }
  assert.doesNotThrow(()=>verifyPreviewBackend(good))
  assert.throws(()=>verifyPreviewBackend({...good,PREVIEW_NEON_ENDPOINT_ID:undefined}))
  assert.throws(()=>verifyPreviewBackend({...good,DATABASE_URL:"postgresql://test:test@ep-production.example.aws.neon.tech/neondb"}))
  assert.throws(()=>verifyPreviewBackend({...good,NEON_AUTH_BASE_URL:"https://ep-production.neonauth.example.aws.neon.tech/neondb/auth"}))
  assert.doesNotThrow(()=>verifyPreviewBackend({VERCEL_ENV:"production"}))
})
