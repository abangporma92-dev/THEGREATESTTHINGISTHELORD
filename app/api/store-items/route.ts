import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { NextResponse, type NextRequest } from "next/server"
import { auth } from "@/lib/auth/server"
import { db } from "@/lib/db"
import { storeItems, userProfiles } from "@/lib/db/schema"
import { isTrustedAppOrigin } from "@/lib/auth-origin"
import { deleteListingImage, getListingImageSrc, putListingImage } from "@/lib/listing-images"
import { getOwnerCreatedStoreItem, storeItemIdExists } from "@/lib/store-items"
import type { Item } from "@/lib/abang"

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
}
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function readText(formData: FormData, key: string, maximumLength: number) {
  const value = formData.get(key)
  if (typeof value !== "string") return ""
  const normalized = value.trim()
  return normalized.length <= maximumLength ? normalized : ""
}

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status })
}

export async function POST(request: NextRequest) {
  let uploadedTarget: string | null = null

  try {
    const { data: session } = await auth.getSession()
    if (!session?.user) return errorResponse("Sign in to add a dress to your shop.", 401)
    if (!isTrustedAppOrigin(request)) {
      return errorResponse("This request did not come from the app. Reload the page and try again.", 403)
    }

    const [profile] = await db
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName, storeAddress: userProfiles.storeAddress })
      .from(userProfiles)
      .where(eq(userProfiles.userId, session.user.id))
      .limit(1)

    if (profile?.accountType !== "owner" || !profile.storeName) {
      return errorResponse("Only shop owners can add listings.", 403)
    }

    const formData = await request.formData()
    const name = readText(formData, "name", 100)
    const description = readText(formData, "description", 1_200)
    const category = readText(formData, "category", 60)
    const pricePerDayValue = readText(formData, "pricePerDay", 16)
    const inventoryCountValue = readText(formData, "inventoryCount", 8)
    const clientRequestId = readText(formData, "clientRequestId", 64)
    const pricePerDay = Number(pricePerDayValue)
    const inventoryCount = Number(inventoryCountValue)
    const file = formData.get("file")

    // The client sends one ID per listing attempt, so a double-click or network retry returns
    // the listing that was already created instead of inserting a duplicate.
    const itemId = UUID_PATTERN.test(clientRequestId) ? clientRequestId.toLowerCase() : randomUUID()
    const alreadyCreated = await getOwnerCreatedStoreItem(session.user.id, itemId)
    if (alreadyCreated) return NextResponse.json({ item: alreadyCreated, duplicate: true }, { status: 200 })
    if (await storeItemIdExists(itemId)) return errorResponse("Reload the page and try adding the dress again.", 409)

    if (name.length < 2 || description.length < 10 || category.length < 2) {
      return errorResponse("Enter a dress name, type, and description before adding the listing.", 400)
    }
    if (!Number.isInteger(pricePerDay) || pricePerDay < 50 || pricePerDay > 1_000_000) {
      return errorResponse("Set a whole-number daily rate between PHP 50 and PHP 1,000,000.", 400)
    }
    if (!Number.isInteger(inventoryCount) || inventoryCount < 1 || inventoryCount > 1_000) {
      return errorResponse("Add between 1 and 1,000 available units.", 400)
    }
    if (!(file instanceof File) || !IMAGE_EXTENSIONS[file.type] || file.size === 0 || file.size > MAX_IMAGE_BYTES) {
      return errorResponse("Choose a JPEG, PNG, WebP, or AVIF product photo up to 4 MB.", 400)
    }

    const image = await putListingImage(`store-items/${itemId}-${randomUUID()}.${IMAGE_EXTENSIONS[file.type]}`, file)
    uploadedTarget = image.cleanupTarget

    const inserted = await db
      .insert(storeItems)
      .values({
        id: itemId,
        ownerUserId: session.user.id,
        name,
        description,
        category,
        storeName: profile.storeName,
        storeLocation: profile.storeAddress?.trim() || "Manila",
        storeOwnerName: session.user.name?.trim() || "Shop owner",
        imagePathname: image.storedValue,
        videoPathname: null,
        pricePerDay,
        inventoryCount,
        availability: "Available",
        isActive: true,
      })
      .onConflictDoNothing({ target: storeItems.id })
      .returning({ id: storeItems.id })

    if (inserted.length === 0) {
      await deleteListingImage(uploadedTarget)
      uploadedTarget = null
      const concurrent = await getOwnerCreatedStoreItem(session.user.id, itemId)
      if (concurrent) return NextResponse.json({ item: concurrent, duplicate: true }, { status: 200 })
      return errorResponse("Reload the page and try adding the dress again.", 409)
    }
    uploadedTarget = null

    const item: Item = {
      id: itemId,
      name,
      description,
      category,
      store: profile.storeName,
      storeOwner: session.user.name?.trim() || "Shop owner",
      storeLocation: profile.storeAddress?.trim() || "Manila",
      inventoryCount,
      availability: "Available",
      image: getListingImageSrc(image.storedValue),
      pricePerDay,
      reviews: [],
      stock: {
        total: inventoryCount,
        availableNow: inventoryCount,
        reservedUpcoming: 0,
        rentedOut: 0,
        overdue: 0,
        inInspection: 0,
        damaged: 0,
        conflictingReservations: 0,
      },
    }

    return NextResponse.json({ item }, { status: 201 })
  } catch (error) {
    await deleteListingImage(uploadedTarget)
    console.error("[v0] Owner listing creation failed", error)
    return errorResponse("We couldn't add this dress. Please try again.", 500)
  }
}
