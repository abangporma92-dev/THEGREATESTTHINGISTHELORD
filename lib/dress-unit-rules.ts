export type DressUnitStatus = "available" | "held" | "damaged" | "cleaning" | "retired"
export type UnitConditionAction = "damage" | "repair" | "cleaning" | "cleaned" | "retire"

export function nextUnitCondition(status: DressUnitStatus, action: UnitConditionAction): DressUnitStatus | null {
  if (action === "damage" && (status === "available" || status === "cleaning")) return "damaged"
  if (action === "repair" && status === "damaged") return "available"
  if (action === "cleaning" && status === "available") return "cleaning"
  if (action === "cleaned" && status === "cleaning") return "available"
  if (action === "retire" && (status === "available" || status === "damaged" || status === "cleaning")) return "retired"
  return null
}

export function countPhysicalUnits(units: ReadonlyArray<{ status: DressUnitStatus }>) {
  return {
    inventoryCount: units.filter(u => u.status !== "retired").length,
    // Existing Phase 2A capacity logic treats damaged_count as all non-rentable
    // maintenance stock, including cleaning. Held rentals are counted separately.
    damagedCount: units.filter(u => u.status === "damaged" || u.status === "cleaning").length,
  }
}

export function clearanceUnitStatus(rentable: boolean, cleaningRequired: boolean): DressUnitStatus {
  if (cleaningRequired) return "cleaning"
  return rentable ? "available" : "damaged"
}
