"use server"

import { eq } from "drizzle-orm"
import { auth } from "@/lib/auth/server"
import { db } from "@/lib/db"
import { userProfiles } from "@/lib/db/schema"
import type { Availability, Item } from "@/lib/abang"
import { deactivateOwnerStoreItem, describeSaveStoreItemFailure, getStoreCatalog, saveOwnerStoreItemChanges } from "@/lib/store-items"

export async function refreshStoreCatalog() {
  try {
    const { data: session } = await auth.getSession()
    if (!session?.user) return { success: false as const, error: "Your session expired. Sign in again." }
    return { success: true as const, items: await getStoreCatalog() }
  } catch (error) {
    console.error("[v0] Store catalog could not be refreshed", error)
    return { success: false as const, error: "We couldn't load the latest listings." }
  }
}

function getObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {}
}

export async function updateOwnerStoreItem(itemIdInput: unknown, changesInput: unknown) {
  try {
    const { data: session } = await auth.getSession()
    if (!session?.user) return { success: false as const, error: "Your session expired. Sign in again to manage dresses." }

    const itemId = typeof itemIdInput === "string" ? itemIdInput.trim() : ""
    if (!itemId || itemId.length > 120) {
      return { success: false as const, error: "Choose a valid dress to update." }
    }

    const [profile] = await db
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, session.user.id))
      .limit(1)

    if (profile?.accountType !== "owner" || !profile.storeName) {
      return { success: false as const, error: "Only store owners can manage dresses." }
    }

    const values = getObject(changesInput)
    const changes: Partial<Pick<Item, "pricePerDay" | "availability" | "inventoryCount" | "description">> & { damagedCount?: number } = {}

    if ("damagedCount" in values) {
      const damagedCount = values.damagedCount
      if (typeof damagedCount !== "number" || !Number.isInteger(damagedCount) || damagedCount < 0 || damagedCount > 1_000) {
        return { success: false as const, error: "Set damaged or unrentable units between 0 and 1,000 whole units." }
      }
      changes.damagedCount = damagedCount
    }

    if ("pricePerDay" in values) {
      const price = values.pricePerDay
      if (typeof price !== "number" || !Number.isInteger(price) || price < 50 || price > 1_000_000) {
        return { success: false as const, error: "Set a whole-number daily rate between PHP 50 and PHP 1,000,000." }
      }
      changes.pricePerDay = price
    }

    if ("inventoryCount" in values) {
      const inventoryCount = values.inventoryCount
      if (typeof inventoryCount !== "number" || !Number.isInteger(inventoryCount) || inventoryCount < 0 || inventoryCount > 1_000) {
        return { success: false as const, error: "Set stock between 0 and 1,000 whole units." }
      }
      changes.inventoryCount = inventoryCount
    }

    if ("availability" in values) {
      const availability = values.availability
      if (availability !== "Available" && availability !== "Unavailable") {
        return { success: false as const, error: "Choose a valid availability status." }
      }
      changes.availability = availability as Availability
    }

  if ("description" in values) {
    const description = typeof values.description === "string" ? values.description.trim() : ""
    if (description.length < 10 || description.length > 1_200) {
      return { success: false as const, error: "Keep the description between 10 and 1,200 characters." }
    }
    changes.description = description
  }

  if (Object.keys(changes).length === 0) {
    return { success: false as const, error: "Choose a description, price, stock, or availability change." }
  }

    const saved = await saveOwnerStoreItemChanges(
      session.user.id,
      profile.storeName,
      itemId,
      changes,
    )

    if (!saved.ok) {
      return { success: false as const, error: describeSaveStoreItemFailure(saved, changes.inventoryCount) }
    }

    return { success: true as const }
  } catch (error) {
    console.error("[v0] Owner inventory update failed", error)
    return { success: false as const, error: "We couldn't save this dress. Please try again." }
  }
}

export async function removeOwnerStoreItem(itemIdInput: unknown) {
  try {
    const { data: session } = await auth.getSession()
    if (!session?.user) return { success: false as const, error: "Your session expired. Sign in again to manage dresses." }

    const itemId = typeof itemIdInput === "string" ? itemIdInput.trim() : ""
    if (!itemId || itemId.length > 120) {
      return { success: false as const, error: "Choose a valid dress to remove." }
    }

    const [profile] = await db
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, session.user.id))
      .limit(1)

    if (profile?.accountType !== "owner" || !profile.storeName) {
      return { success: false as const, error: "Only store owners can remove dresses." }
    }

    const removed = await deactivateOwnerStoreItem(session.user.id, profile.storeName, itemId)
    if (!removed) {
      return { success: false as const, error: "This listing is already removed or is not assigned to your store." }
    }

    return { success: true as const }
  } catch (error) {
    console.error("[v0] Owner listing removal failed", error)
    return { success: false as const, error: "We couldn't remove this dress. Please try again." }
  }
}
