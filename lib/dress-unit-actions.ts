"use server"

import { auth } from "@/lib/auth/server"
import { mutateOwnerUnit, readOwnerInventory, readOwnerUnitHistory } from "@/lib/dress-units"
import type { UnitConditionAction } from "@/lib/dress-unit-rules"

export async function loadOwnerInventory() {
  try {
    const { data } = await auth.getSession()
    if (!data?.user) return { success: false as const, error: "Sign in again." }
    const items = await readOwnerInventory(data.user.id)
    return items ? { success: true as const, items } : { success: false as const, error: "Only shop owners can access inventory." }
  } catch (error) {
    console.error("Unable to load physical inventory", error)
    return { success: false as const, error: "Inventory is unavailable. Reload or ask the administrator to check the database migration." }
  }
}

export async function loadDressUnitHistory(unitId: unknown) {
  try {
    const { data } = await auth.getSession()
    if (!data?.user || typeof unitId !== "string" || unitId.length > 120) return { success: false as const, error: "Choose a valid dress and sign in." }
    const events = await readOwnerUnitHistory(data.user.id, unitId)
    return events ? { success: true as const, events } : { success: false as const, error: "Dress not found in your shop." }
  } catch { return { success: false as const, error: "Unable to load dress history." } }
}

export async function saveDressUnit(input: unknown) {
  try {
    const { data } = await auth.getSession()
    if (!data?.user) return { success: false as const, error: "Sign in again." }
    if (!input || typeof input !== "object") return { success: false as const, error: "Invalid inventory change." }
    const v = input as Record<string, unknown>
    const actions = ["add", "damage", "repair", "cleaning", "cleaned", "retire", "reconcile"] as const
    if (typeof v.action !== "string" || !actions.includes(v.action as typeof actions[number]) || typeof v.itemId !== "string" || !v.itemId || v.itemId.length > 120 || typeof v.clientId !== "string" || !/^[0-9a-f-]{36}$/i.test(v.clientId))
      return { success: false as const, error: "Invalid inventory change." }
    const result = await mutateOwnerUnit(data.user.id, { action: v.action as UnitConditionAction | "add" | "reconcile", itemId: v.itemId,
      unitId: typeof v.unitId === "string" && v.unitId.length <= 120 ? v.unitId : "", requestId: typeof v.requestId === "string" && v.requestId.length <= 120 ? v.requestId : "",
      quantity: typeof v.quantity === "number" ? v.quantity : 0, reason: typeof v.reason === "string" ? v.reason.trim() : "", confirmed: v.confirmed === true, clientId: v.clientId })
    return result.ok ? { success: true as const } : { success: false as const, error: result.error }
  } catch (error) {
    console.error("Physical inventory change failed", error)
    return { success: false as const, error: "Inventory change failed. Refresh before trying again." }
  }
}

// A read-only consequence preview; the actual mutation rechecks current stock.
export async function previewUnitUnavailability(itemId: unknown, unitId: unknown) {
  try {
    const { data } = await auth.getSession()
    if (!data?.user || typeof itemId !== "string" || typeof unitId !== "string") return { success: false as const, error: "Choose a dress from your shop." }
    const items = await readOwnerInventory(data.user.id)
    const item = items?.find(i => i.id === itemId && i.isActive)
    const unit = item?.units.find(u => u.id === unitId)
    if (!item || item.issue || item.unassigned.length || !unit || unit.status !== "available") return { success: false as const, error: "The dress is no longer available, or inventory requires reconciliation." }
    const { previewStoreItemDamage } = await import("@/lib/store-items")
    const { db } = await import("@/lib/db")
    const { userProfiles } = await import("@/lib/db/schema")
    const { eq } = await import("drizzle-orm")
    const [profile] = await db.select({ storeName: userProfiles.storeName }).from(userProfiles).where(eq(userProfiles.userId, data.user.id))
    if (!profile?.storeName) return { success: false as const, error: "Shop not found." }
    const result = await previewStoreItemDamage(data.user.id, profile.storeName, itemId, 1)
    return result.ok ? { success: true as const, preview: result.preview } : { success: false as const, error: result.error }
  } catch { return { success: false as const, error: "Unable to preview the change. Refresh and try again." } }
}
