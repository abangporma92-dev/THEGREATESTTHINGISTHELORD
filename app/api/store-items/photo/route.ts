import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth/server"
import { db } from "@/lib/db"
import { userProfiles } from "@/lib/db/schema"
import { isTrustedAppOrigin } from "@/lib/auth-origin"
import { deleteListingImage, getListingImageSrc, putListingImage } from "@/lib/listing-images"
import { canOwnerManageStoreItem, describeSaveStoreItemFailure, saveOwnerStoreItemChanges } from "@/lib/store-items"

const MAX_IMAGE_SIZE = 4 * 1024 * 1024
const imageExtensions: Record<string, string> = {
  "image/avif": "avif",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
}

export async function POST(request: NextRequest) {
  let uploadedTarget: string | null = null

  try {
    const { data: session } = await auth.getSession()
    if (!session?.user) {
      return NextResponse.json({ error: "Sign in again to update a dress photo." }, { status: 401 })
    }
    if (!isTrustedAppOrigin(request)) {
      return NextResponse.json(
        { error: "This request did not come from the app. Reload the page and try again." },
        { status: 403 },
      )
    }

    const formData = await request.formData()
    const itemIdValue = formData.get("itemId")
    const file = formData.get("file")
    const itemId = typeof itemIdValue === "string" ? itemIdValue.trim() : ""

    if (!itemId || itemId.length > 120) {
      return NextResponse.json({ error: "Choose a valid dress to update." }, { status: 400 })
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Choose an image file to upload." }, { status: 400 })
    }
    if (!imageExtensions[file.type] || file.size <= 0 || file.size > MAX_IMAGE_SIZE) {
      return NextResponse.json({ error: "Use a JPG, PNG, WebP, AVIF, or GIF image up to 4 MB." }, { status: 400 })
    }

    const [profile] = await db
      .select({ accountType: userProfiles.accountType, storeName: userProfiles.storeName })
      .from(userProfiles)
      .where(eq(userProfiles.userId, session.user.id))
      .limit(1)

    if (profile?.accountType !== "owner" || !profile.storeName) {
      return NextResponse.json({ error: "Only store owners can manage dress photos." }, { status: 403 })
    }

    const canManage = await canOwnerManageStoreItem(session.user.id, profile.storeName, itemId)
    if (!canManage) {
      return NextResponse.json({ error: "This dress is not assigned to your store, or it was removed." }, { status: 404 })
    }

    const image = await putListingImage(`store-items/${randomUUID()}.${imageExtensions[file.type]}`, file)
    uploadedTarget = image.cleanupTarget

    const saved = await saveOwnerStoreItemChanges(session.user.id, profile.storeName, itemId, {
      imagePathname: image.storedValue,
    })

    if (!saved.ok) {
      await deleteListingImage(uploadedTarget)
      uploadedTarget = null
      return NextResponse.json({ error: describeSaveStoreItemFailure(saved) }, { status: saved.reason === "not_owner" ? 403 : 409 })
    }

    uploadedTarget = null
    return NextResponse.json({ imageUrl: getListingImageSrc(image.storedValue) })
  } catch (error) {
    await deleteListingImage(uploadedTarget)
    console.error("[v0] Owner dress photo upload failed", error)
    return NextResponse.json({ error: "We couldn't upload this photo. Please try again." }, { status: 500 })
  }
}
