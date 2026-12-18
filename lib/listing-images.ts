import "server-only"

import { del, put } from "@vercel/blob"

export type StoredListingImage = {
  /** Value saved in store_items.image_pathname: a public URL, or a private pathname served by /api/store-items/image. */
  storedValue: string
  /** Value removed again if the database write fails. */
  cleanupTarget: string
}

function isAccessMismatch(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return /access|private store|public store/i.test(message)
}

/**
 * Public access matches the connected Blob store (PR #2). Older stores were created as private,
 * so a store that rejects public access falls back to private storage instead of failing the upload.
 */
export async function putListingImage(pathname: string, file: File): Promise<StoredListingImage> {
  try {
    const blob = await put(pathname, file, { access: "public", addRandomSuffix: false, contentType: file.type })
    return { storedValue: blob.url, cleanupTarget: blob.url }
  } catch (error) {
    if (!isAccessMismatch(error)) throw error
    const blob = await put(pathname, file, { access: "private", addRandomSuffix: false, contentType: file.type })
    return { storedValue: blob.pathname, cleanupTarget: blob.pathname }
  }
}

export async function deleteListingImage(target: string | null) {
  if (!target) return
  try {
    await del(target)
  } catch (error) {
    console.error("[v0] Failed to clean up an unlinked listing photo", error)
  }
}

export function getListingImageSrc(storedValue: string) {
  if (storedValue.startsWith("/") || /^https?:\/\//i.test(storedValue)) return storedValue
  return `/api/store-items/image?pathname=${encodeURIComponent(storedValue)}`
}
