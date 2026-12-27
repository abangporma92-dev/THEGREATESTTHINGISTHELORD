"use client"

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react"
import { ImagePlus, LoaderCircle, Plus, Search, Star, Store, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { getItemAvailability, type Availability, type Item, type Notification, type ShopRatingSummary } from "@/lib/abang"
import { NotificationCenter } from "./notification-center"
import { StatusBadge } from "./ui"

export type OwnerActionResult = { success: true } | { success: false; error: string }
export type OwnerItemChanges = Partial<Pick<Item, "pricePerDay" | "availability" | "inventoryCount" | "description">> & {
  damagedCount?: number
}
export type NewStoreItemInput = {
  name: string
  description: string
  category: string
  pricePerDay: number
  inventoryCount: number
  photo: File
  clientRequestId: string
}
export type NewStoreItemResult = { success: true; item: Item } | { success: false; error: string }
export type ShopProfileUpdateResult = { success: true; storeDescription: string } | { success: false; error: string }

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"]

export function OwnerItemsScreen({
  shopName,
  shopDescription,
  shopRating,
  notifications,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onUpdateShopDescription,
  items,
  onUpdateItem,
  onUploadPhoto,
  onCreateItem,
  onRemoveItem,
}: {
  shopName: string
  shopDescription: string
  shopRating: ShopRatingSummary
  notifications: Notification[]
  onMarkNotificationRead: (id: string) => void | Promise<void>
  onMarkAllNotificationsRead: () => void | Promise<void>
  onUpdateShopDescription: (description: string) => Promise<ShopProfileUpdateResult>
  items: Item[]
  onUpdateItem: (id: string, changes: OwnerItemChanges) => Promise<OwnerActionResult>
  onUploadPhoto: (id: string, file: File) => Promise<OwnerActionResult>
  onCreateItem: (input: NewStoreItemInput) => Promise<NewStoreItemResult>
  onRemoveItem: (id: string) => Promise<OwnerActionResult>
}) {
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [shopQuery, setShopQuery] = useState("")
  const [isEditingShopDescription, setIsEditingShopDescription] = useState(false)
  const [shopDescriptionDraft, setShopDescriptionDraft] = useState(shopDescription)
  const [isSavingShopDescription, setIsSavingShopDescription] = useState(false)
  const [shopDescriptionError, setShopDescriptionError] = useState("")
  const [shopDescriptionStatus, setShopDescriptionStatus] = useState("")
  const normalizedQuery = shopQuery.trim().toLocaleLowerCase()
  const filteredItems = items.filter((item) =>
    [item.name, item.category, item.description].some((value) => value.toLocaleLowerCase().includes(normalizedQuery)),
  )

  useEffect(() => {
    setShopDescriptionDraft(shopDescription)
  }, [shopDescription])

  async function saveShopDescription(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const description = shopDescriptionDraft.trim()
    if (description.length < 10 || description.length > 1_000) {
      setShopDescriptionError("Keep the shop description between 10 and 1,000 characters.")
      setShopDescriptionStatus("")
      return
    }
    if (description === shopDescription) {
      setIsEditingShopDescription(false)
      return
    }

    setIsSavingShopDescription(true)
    setShopDescriptionError("")
    setShopDescriptionStatus("")
    try {
      const result = await onUpdateShopDescription(description)
      if (!result.success) {
        setShopDescriptionError(result.error)
        return
      }
      setShopDescriptionDraft(result.storeDescription)
      setShopDescriptionStatus("Shop description saved.")
      setIsEditingShopDescription(false)
    } catch {
      setShopDescriptionError("We couldn't update your shop description. Please try again.")
    } finally {
      setIsSavingShopDescription(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-4 px-3 py-4 sm:px-6 sm:py-8">
      <header className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Store aria-hidden="true" className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[9px] font-semibold uppercase tracking-[0.17em] text-muted-foreground">Your shop</p>
            <h1 className="mt-0.5 break-words text-[17px] font-semibold leading-tight tracking-tight text-foreground">{shopName}</h1>
            <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-muted-foreground">
              {shopDescription || "Add a short description to introduce your shop to renters."}
            </p>
            <button
              type="button"
              aria-expanded={isEditingShopDescription}
              aria-controls="shop-description-form"
              onClick={() => {
                setShopDescriptionDraft(shopDescription)
                setShopDescriptionError("")
                setIsEditingShopDescription((value) => !value)
              }}
              className="mt-1 inline-flex min-h-7 items-center rounded-full px-2 text-[10px] font-semibold text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {isEditingShopDescription ? "Close editor" : "Edit description"}
            </button>
          </div>
        </div>
        <NotificationCenter
          notifications={notifications}
          onMarkRead={onMarkNotificationRead}
          onMarkAllRead={onMarkAllNotificationsRead}
        />
      </header>

      {isEditingShopDescription ? (
        <form id="shop-description-form" onSubmit={saveShopDescription} className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-3.5 shadow-sm" aria-busy={isSavingShopDescription}>
          <label className="grid gap-1.5 text-[10px] font-medium text-foreground">
            Shop description
            <textarea
              required
              minLength={10}
              maxLength={1_000}
              rows={3}
              value={shopDescriptionDraft}
              onChange={(event) => setShopDescriptionDraft(event.target.value)}
              className="resize-y rounded-xl border border-input bg-background px-3 py-2 text-xs leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            />
          </label>
          {shopDescriptionError ? <p role="alert" className="text-[10px] text-destructive">{shopDescriptionError}</p> : null}
          <div className="flex gap-2">
            <Button type="submit" disabled={isSavingShopDescription} aria-busy={isSavingShopDescription} className="min-h-9 flex-1 rounded-full">
              {isSavingShopDescription ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
              {isSavingShopDescription ? "Saving..." : "Save shop description"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isSavingShopDescription}
              onClick={() => {
                setShopDescriptionDraft(shopDescription)
                setShopDescriptionError("")
                setIsEditingShopDescription(false)
              }}
              className="min-h-9 rounded-full px-4"
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {shopDescriptionStatus ? <p role="status" className="text-[10px] font-medium text-muted-foreground">{shopDescriptionStatus}</p> : null}

      <section aria-label="Shop rating summary" className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl bg-primary p-3.5 text-primary-foreground shadow-sm">
        <div className="min-w-0">
          <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-primary-foreground/70">Shop rating</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            {shopRating.count ? <Star aria-hidden="true" className="size-4 fill-accent text-accent" /> : null}
            <span className="text-xl font-semibold leading-none">{shopRating.count ? shopRating.average.toFixed(1) : "New"}</span>
            <span className="text-[9px] text-primary-foreground/80">
              {shopRating.count ? `${shopRating.count} ${shopRating.count === 1 ? "rental rating" : "rental ratings"}` : "No rental ratings yet"}
            </span>
          </div>
          <p className="mt-1.5 text-[9px] leading-relaxed text-primary-foreground/75">
            Shop average across completed item rental ratings. Each dress keeps its own separate item rating.
          </p>
        </div>
        <div className="min-w-[54px] rounded-xl bg-white/10 px-2.5 py-2 text-center">
          <p className="text-lg font-semibold leading-none">{items.length}</p>
          <p className="mt-1 text-[8px] text-primary-foreground/75">{items.length === 1 ? "listing" : "listings"}</p>
        </div>
      </section>

      <section aria-labelledby="shop-listings-title" className="flex flex-col gap-3">
        <header className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[9px] font-semibold uppercase tracking-[0.17em] text-muted-foreground">Collection</p>
            <h2 id="shop-listings-title" className="mt-0.5 text-[15px] font-semibold text-foreground">Shop dresses</h2>
          </div>
          <Button type="button" size="sm" onClick={() => setShowCreateForm((value) => !value)} className="min-h-9 shrink-0 rounded-full px-3 text-[10px]">
            {showCreateForm ? <X data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
            {showCreateForm ? "Close" : "Add dress"}
          </Button>
        </header>

        <label className="relative block">
          <span className="sr-only">Search dresses in your shop</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={shopQuery}
            onChange={(event) => setShopQuery(event.target.value)}
            placeholder="Search your dresses"
            className="h-10 w-full rounded-full border border-input bg-card pl-9 pr-10 text-xs text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
          {shopQuery ? (
            <button
              type="button"
              onClick={() => setShopQuery("")}
              aria-label="Clear shop search"
              className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </label>
        <p role="status" className="text-[10px] text-muted-foreground">
          {filteredItems.length} of {items.length} {items.length === 1 ? "dress" : "dresses"} in your shop
        </p>
      </section>

      {showCreateForm ? (
        <CreateListingForm onCreate={onCreateItem} onCancel={() => setShowCreateForm(false)} />
      ) : null}

      {filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-card px-4 py-8 text-center">
          <p className="text-[12px] font-semibold text-foreground">
            {items.length === 0 ? "Your shop is ready for its first dress" : "No dresses match that search"}
          </p>
          <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
            {items.length === 0 ? "Add a listing to start building your rental collection." : "Try a different name, type, or description."}
          </p>
          {items.length === 0 ? (
            <Button type="button" size="sm" onClick={() => setShowCreateForm(true)} className="mt-3 rounded-full px-4">
              <Plus data-icon="inline-start" />
              Add your first dress
            </Button>
          ) : null}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {filteredItems.map((item) => (
            <OwnerItemCard
              key={item.id}
              item={item}
              onUpdateItem={onUpdateItem}
              onUploadPhoto={onUploadPhoto}
              onRemoveItem={onRemoveItem}
            />
          ))}
        </ul>
      )}
    </main>
  )
}

function CreateListingForm({
  onCreate,
  onCancel,
}: {
  onCreate: (input: NewStoreItemInput) => Promise<NewStoreItemResult>
  onCancel: () => void
}) {
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [category, setCategory] = useState("")
  const [price, setPrice] = useState("")
  const [stock, setStock] = useState("1")
  const [photo, setPhoto] = useState<File | null>(null)
  const [error, setError] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const clientRequestIdRef = useRef<string | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting) return
    const normalizedName = name.trim()
    const normalizedDescription = description.trim()
    const normalizedCategory = category.trim()
    const pricePerDay = Number(price)
    const inventoryCount = Number(stock)

    if (normalizedName.length < 2 || normalizedName.length > 100) {
      setError("Use a dress name between 2 and 100 characters.")
      return
    }
    if (normalizedDescription.length < 10 || normalizedDescription.length > 1_200) {
      setError("Keep the description between 10 and 1,200 characters.")
      return
    }
    if (normalizedCategory.length < 2 || normalizedCategory.length > 60) {
      setError("Enter a dress type between 2 and 60 characters.")
      return
    }
    if (!Number.isInteger(pricePerDay) || pricePerDay < 50 || pricePerDay > 1_000_000) {
      setError("Set a whole-number rate from PHP 50 to PHP 1,000,000.")
      return
    }
    if (!Number.isInteger(inventoryCount) || inventoryCount < 1 || inventoryCount > 1_000) {
      setError("Add between 1 and 1,000 available units.")
      return
    }
    if (!photo || !IMAGE_TYPES.includes(photo.type) || photo.size > MAX_IMAGE_BYTES || photo.size === 0) {
      setError("Choose a JPEG, PNG, WebP, or AVIF product photo up to 4 MB.")
      return
    }

    setError("")
    setIsSubmitting(true)
    clientRequestIdRef.current ??= crypto.randomUUID()
    try {
      const result = await onCreate({
        name: normalizedName,
        description: normalizedDescription,
        category: normalizedCategory,
        pricePerDay,
        inventoryCount,
        photo,
        clientRequestId: clientRequestIdRef.current,
      })
      if (!result.success) {
        setError(result.error)
        return
      }
      onCancel()
    } catch {
      setError("We couldn't add this dress. Please try again.")
    } finally {
      setIsSubmitting(false)
    }
  }

  function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    setPhoto(event.currentTarget.files?.[0] ?? null)
    setError("")
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-sm" aria-busy={isSubmitting}>
      <div>
        <h2 className="text-[13px] font-semibold text-foreground">Add a dress</h2>
        <p className="mt-0.5 text-[9px] leading-relaxed text-muted-foreground">A clear product photo helps renters choose with confidence.</p>
      </div>
      <label className="grid gap-1 text-[9px] font-medium text-muted-foreground">
        Dress name
        <input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} className="h-9 rounded-xl border border-input bg-background px-2.5 text-[10px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
      </label>
      <label className="grid gap-1 text-[9px] font-medium text-muted-foreground">
        Dress type
        <input required maxLength={60} list="porma-dress-categories" value={category} onChange={(event) => setCategory(event.target.value)} placeholder="For example, Evening" className="h-9 rounded-xl border border-input bg-background px-2.5 text-[10px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
        <datalist id="porma-dress-categories">
          <option value="Midi" />
          <option value="Wedding guest" />
          <option value="Evening" />
          <option value="Formal" />
          <option value="Cocktail" />
        </datalist>
      </label>
      <label className="grid gap-1 text-[9px] font-medium text-muted-foreground">
        Description
        <textarea required minLength={10} maxLength={1_200} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} className="resize-y rounded-xl border border-input bg-background px-2.5 py-2 text-[10px] leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid min-w-0 gap-1 text-[9px] font-medium text-muted-foreground">
          Rate per day (PHP)
          <input required type="number" min={50} max={1_000_000} step={50} inputMode="numeric" value={price} onChange={(event) => setPrice(event.target.value)} className="h-9 min-w-0 rounded-xl border border-input bg-background px-2.5 text-[10px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
        </label>
        <label className="grid min-w-0 gap-1 text-[9px] font-medium text-muted-foreground">
          Units available
          <input required type="number" min={1} max={1_000} step={1} inputMode="numeric" value={stock} onChange={(event) => setStock(event.target.value)} className="h-9 min-w-0 rounded-xl border border-input bg-background px-2.5 text-[10px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
        </label>
      </div>
      <label className="grid gap-1 text-[9px] font-medium text-muted-foreground">
        Product photo
        <input ref={fileInputRef} required type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={handlePhotoChange} className="min-w-0 rounded-xl border border-input bg-background p-2 text-[9px] text-foreground file:mr-2 file:rounded-full file:border-0 file:bg-secondary file:px-2.5 file:py-1.5 file:text-[9px] file:font-semibold file:text-foreground" />
        <span className="text-[8px] font-normal">JPEG, PNG, WebP, or AVIF · up to 4 MB</span>
      </label>
      {photo ? <p className="truncate text-[9px] text-muted-foreground">Selected: {photo.name}</p> : null}
      {error ? <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-[9px] text-destructive">{error}</p> : null}
      <div className="flex gap-2 pt-1">
        <Button type="submit" disabled={isSubmitting} className="min-h-9 flex-1 rounded-full text-[10px]">
          <ImagePlus data-icon="inline-start" />
          {isSubmitting ? "Adding dress…" : "Add listing"}
        </Button>
        <Button type="button" variant="outline" disabled={isSubmitting} onClick={onCancel} className="min-h-9 rounded-full px-4 text-[10px]">
          Cancel
        </Button>
      </div>
    </form>
  )
}

function StockCell({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-muted/60 px-2 py-1.5">
      <dt className="text-[8px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-[11px] font-semibold text-foreground">{value}</dd>
    </div>
  )
}

function OwnerItemCard({
  item,
  onUpdateItem,
  onUploadPhoto,
  onRemoveItem,
}: {
  item: Item
  onUpdateItem: (id: string, changes: OwnerItemChanges) => Promise<OwnerActionResult>
  onUploadPhoto: (id: string, file: File) => Promise<OwnerActionResult>
  onRemoveItem: (id: string) => Promise<OwnerActionResult>
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [descriptionDraft, setDescriptionDraft] = useState(item.description)
  const [priceDraft, setPriceDraft] = useState(String(item.pricePerDay))
  const [inventoryDraft, setInventoryDraft] = useState(String(item.inventoryCount))
  const [damagedDraft, setDamagedDraft] = useState(String(item.stock?.damaged ?? 0))
  const [isSaving, setIsSaving] = useState(false)
  const [isRemoving, setIsRemoving] = useState(false)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const [itemError, setItemError] = useState("")
  const [statusMessage, setStatusMessage] = useState("")
  const itemReviewCount = item.reviews.filter((review) => review.reviewType === "item").length
  const itemRatingAverage = itemReviewCount
    ? item.reviews.reduce((total, review) => total + (review.reviewType === "item" ? review.rating : 0), 0) / itemReviewCount
    : 0

  useEffect(() => {
    setDescriptionDraft(item.description)
    setPriceDraft(String(item.pricePerDay))
    setInventoryDraft(String(item.inventoryCount))
    setDamagedDraft(String(item.stock?.damaged ?? 0))
  }, [item.description, item.inventoryCount, item.pricePerDay, item.stock?.damaged])

  const nextAvailability: Availability = item.availability === "Available" ? "Unavailable" : "Available"

  async function persist(changes: OwnerItemChanges, message: string) {
    setIsSaving(true)
    setItemError("")
    setStatusMessage("")
    try {
      const result = await onUpdateItem(item.id, changes)
      if (!result.success) {
        setItemError(result.error)
        return
      }
      setStatusMessage(message)
    } catch {
      setItemError("We couldn't save this dress. Please try again.")
    } finally {
      setIsSaving(false)
    }
  }

  async function saveDescription() {
    const description = descriptionDraft.trim()
    if (description.length < 10 || description.length > 1_200) {
      setItemError("Keep the description between 10 and 1,200 characters.")
      setStatusMessage("")
      return
    }
    if (description === item.description) {
      setItemError("")
      return
    }
    await persist({ description }, "Description saved.")
  }

  async function savePrice() {
    const pricePerDay = Number(priceDraft)
    if (!Number.isInteger(pricePerDay) || pricePerDay < 50 || pricePerDay > 1_000_000) {
      setItemError("Enter a whole-number rate from PHP 50 to PHP 1,000,000.")
      setStatusMessage("")
      return
    }
    if (pricePerDay !== item.pricePerDay) await persist({ pricePerDay }, "Daily rate saved.")
  }

  async function saveInventoryCount() {
    const inventoryCount = Number(inventoryDraft)
    if (!Number.isInteger(inventoryCount) || inventoryCount < 0 || inventoryCount > 1_000) {
      setItemError("Set stock between 0 and 1,000 whole units.")
      setStatusMessage("")
      return
    }
    if (inventoryCount !== item.inventoryCount) await persist({ inventoryCount }, "Stock count saved.")
  }

  async function toggleAvailability() {
    await persist({ availability: nextAvailability }, "Availability saved.")
  }

  async function saveDamagedCount() {
    const damagedCount = Number(damagedDraft)
    if (!Number.isInteger(damagedCount) || damagedCount < 0 || damagedCount > item.inventoryCount) {
      setItemError(`Set damaged or unrentable units between 0 and ${item.inventoryCount}.`)
      setStatusMessage("")
      return
    }
    if (damagedCount !== (item.stock?.damaged ?? 0)) {
      await persist({ damagedCount }, "Damaged stock count saved.")
    }
  }

  async function handlePhoto(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setItemError("")
    setStatusMessage("")
    if (!IMAGE_TYPES.includes(file.type) || file.size > MAX_IMAGE_BYTES || file.size === 0) {
      setItemError("Choose a JPEG, PNG, WebP, or AVIF image up to 4 MB.")
      input.value = ""
      return
    }
    setIsSaving(true)
    try {
      const result = await onUploadPhoto(item.id, file)
      if (!result.success) {
        setItemError(result.error)
        return
      }
      setStatusMessage("Photo updated.")
    } catch {
      setItemError("We couldn't upload this photo. Please try again.")
    } finally {
      input.value = ""
      setIsSaving(false)
    }
  }

  async function removeListing() {
    setIsRemoving(true)
    setItemError("")
    setStatusMessage("")
    try {
      const result = await onRemoveItem(item.id)
      if (!result.success) {
        setItemError(result.error)
        return
      }
    } catch {
      setItemError("We couldn't remove this dress. Please try again.")
    } finally {
      setIsRemoving(false)
      setConfirmRemoval(false)
    }
  }

  return (
    <li className="min-w-0 rounded-2xl border border-border bg-card p-3 shadow-sm">
      <div className="flex gap-3">
        <div className="w-[84px] shrink-0">
          <div className="aspect-[4/5] overflow-hidden rounded-xl bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={item.image} alt={item.name} className="size-full object-cover" />
          </div>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={handlePhoto} className="sr-only" aria-label={`Upload a new photo for ${item.name}`} />
          <button type="button" disabled={isSaving || isRemoving} onClick={() => fileRef.current?.click()} className="mt-1.5 flex min-h-8 w-full items-center justify-center gap-1 rounded-full border border-border bg-background px-1.5 text-[9px] font-semibold text-foreground disabled:opacity-50">
            <ImagePlus aria-hidden="true" className="size-3" />
            Change photo
          </button>
        </div>
        <div className="min-w-0 flex-1">
          <div className="min-w-0">
            <h2 className="break-words text-[12px] font-semibold leading-tight text-foreground">{item.name}</h2>
            <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-muted-foreground">{item.category}</p>
            <p
              aria-label={itemReviewCount ? `${itemRatingAverage.toFixed(1)} average item rating from ${itemReviewCount} rentals` : "No item rental ratings yet"}
              className="mt-1.5 flex items-center gap-1 text-[10px] text-foreground"
            >
              <Star aria-hidden="true" className={cn("size-3", itemReviewCount > 0 && "fill-amber-500 text-amber-500")} />
              <span>{itemReviewCount ? itemRatingAverage.toFixed(1) : "New"}</span>
              <span className="text-muted-foreground">
                · Item rating{itemReviewCount ? ` · ${itemReviewCount} ${itemReviewCount === 1 ? "rental" : "rentals"}` : ""}
              </span>
            </p>
            <StatusBadge status={getItemAvailability(item)} className="mt-1.5 px-2 py-0.5 text-[9px]" />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <label className="grid min-w-0 gap-1 text-[9px] font-medium text-muted-foreground">
              Rate per day (PHP)
              <input type="number" min={50} max={1_000_000} step={50} inputMode="numeric" value={priceDraft} onChange={(event) => setPriceDraft(event.target.value)} className="h-8 min-w-0 rounded-lg border border-input bg-background px-2 text-[11px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
              <button type="button" disabled={isSaving || isRemoving} onClick={savePrice} className="min-h-7 rounded-full bg-secondary px-2 text-[9px] font-semibold text-foreground disabled:opacity-50">Save rate</button>
            </label>
            <label className="grid min-w-0 gap-1 text-[9px] font-medium text-muted-foreground">
              Total physical stock
              <input type="number" min={0} max={1_000} step={1} inputMode="numeric" value={inventoryDraft} onChange={(event) => setInventoryDraft(event.target.value)} className="h-8 min-w-0 rounded-lg border border-input bg-background px-2 text-[11px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
              <button type="button" disabled={isSaving || isRemoving} onClick={saveInventoryCount} className="min-h-7 rounded-full bg-secondary px-2 text-[9px] font-semibold text-foreground disabled:opacity-50">Save stock</button>
            </label>
          </div>
        </div>
      </div>

      {item.stock ? (
        <section aria-label={`Inventory breakdown for ${item.name}`} className="mt-3 rounded-xl border border-border bg-background/60 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Stock breakdown</p>
            <p className="text-[9px] text-muted-foreground">{item.stock.availableNow} available now</p>
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-1.5 text-[9px] sm:grid-cols-3">
            <StockCell label="Total stock" value={item.stock.total} />
            <StockCell label="Available now" value={item.stock.availableNow} />
            <StockCell label="Reserved upcoming" value={item.stock.reservedUpcoming} />
            <StockCell label="Currently rented" value={item.stock.rentedOut} />
            <StockCell label="Overdue" value={item.stock.overdue} />
            <StockCell label="In inspection" value={item.stock.inInspection} />
            <StockCell label="Damaged / unrentable" value={item.stock.damaged} />
          </dl>
          <div className="mt-2 flex items-end gap-2">
            <label className="grid min-w-0 flex-1 gap-1 text-[9px] font-medium text-muted-foreground">
              Damaged / unrentable units
              <input type="number" min={0} max={item.inventoryCount} step={1} inputMode="numeric" value={damagedDraft} onChange={(event) => setDamagedDraft(event.target.value)} className="h-8 min-w-0 rounded-lg border border-input bg-background px-2 text-[11px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
            </label>
            <button type="button" disabled={isSaving || isRemoving} onClick={saveDamagedCount} className="min-h-8 rounded-full bg-secondary px-3 text-[9px] font-semibold text-foreground disabled:opacity-50">
              Save damaged
            </button>
          </div>
          <p className="mt-1.5 text-[9px] leading-relaxed text-muted-foreground">
            Damaged items returned from clearance are added here automatically. Lower this count once a unit is repaired and fit to rent again.
          </p>
        </section>
      ) : null}

      <label className="mt-3 grid gap-1 text-[10px] font-medium text-muted-foreground">
        Description
        <textarea rows={3} maxLength={1_200} value={descriptionDraft} onChange={(event) => setDescriptionDraft(event.target.value)} className="resize-y rounded-xl border border-input bg-background px-2.5 py-2 text-[10px] leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30" />
      </label>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <button type="button" disabled={isSaving || isRemoving} onClick={saveDescription} className="min-h-8 rounded-full bg-secondary px-3 text-[10px] font-semibold text-foreground disabled:opacity-50">
          Save description
        </button>
        <button type="button" disabled={isSaving || isRemoving} onClick={toggleAvailability} className="min-h-8 rounded-full border border-border bg-background px-3 text-[10px] font-semibold text-foreground disabled:opacity-50">
          {item.availability === "Available" ? "Pause rentals" : "Resume rentals"}
        </button>
      </div>

      {itemError ? <p role="alert" className="mt-2 rounded-xl bg-destructive/10 px-3 py-2 text-[10px] text-destructive">{itemError}</p> : null}
      {statusMessage ? <p role="status" className="mt-2 text-[10px] font-medium text-muted-foreground">{statusMessage}</p> : null}

      <div className="mt-3 border-t border-border pt-3">
        {confirmRemoval ? (
          <div className="flex flex-col gap-2 rounded-xl bg-muted p-3">
            <p className="text-[9px] leading-relaxed text-foreground">Remove this dress from new rentals? Existing rental history will stay saved.</p>
            <div className="flex gap-2">
              <button type="button" disabled={isRemoving} onClick={() => setConfirmRemoval(false)} className="min-h-8 flex-1 rounded-full border border-border bg-card text-[9px] font-semibold text-foreground">Keep listing</button>
              <button type="button" disabled={isRemoving} onClick={removeListing} className="min-h-8 flex-1 rounded-full bg-destructive px-3 text-[9px] font-semibold text-white disabled:opacity-50">
                {isRemoving ? "Removing…" : "Remove listing"}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" disabled={isSaving || isRemoving} onClick={() => setConfirmRemoval(true)} className="inline-flex min-h-8 items-center gap-1.5 rounded-full px-2 text-[10px] font-semibold text-destructive transition hover:bg-destructive/10 disabled:opacity-50">
            <Trash2 aria-hidden="true" className="size-3.5" />
            Remove listing
          </button>
        )}
      </div>
    </li>
  )
}
