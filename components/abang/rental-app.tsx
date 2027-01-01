"use client"

import { useRef, useState } from "react"
import useSWR from "swr"
import { useRouter } from "next/navigation"
import { authClient } from "@/lib/auth/client"
import { updateOwnerShopDescription } from "@/lib/account-actions"
import {
  type DamageReportInput,
  type Item,
  type Notification,
  type RentalMessage,
  type RentalOverview,
  type RentalRequest,
  type RentalReview,
  type SampleUser,
  type Screen,
  type SearchMode,
  type ShopRatingSummary,
} from "@/lib/abang"
import {
  cancelRentalRequest,
  completeRentalClearance,
  confirmRentalPickup,
  createRentalRequest,
  markAllNotificationsRead,
  markRentalReadyForPickup,
  submitRentalReview,
  markNotificationRead,
  recordRentalReturn,
  refreshRentalOverview,
  sendRentalMessage,
  setRenterChatArchived,
  submitReturnInspection,
  updateOwnerCompletedRentalHistory,
  updateRentalRequestStatus,
} from "@/lib/rental-actions"
import {
  previewOwnerStoreItemDamage,
  refreshStoreCatalog,
  removeOwnerStoreItem,
  reportOwnerStoreItemDamage,
  updateOwnerStoreItem,
} from "@/lib/inventory-actions"
import { AppShell, type AppTab } from "@/components/abang/app-shell"
import { SignInScreen } from "@/components/abang/sign-in-screen"
import { SearchScreen } from "@/components/abang/search-screen"
import { SearchResultsScreen } from "@/components/abang/search-results-screen"
import { DetailsScreen } from "@/components/abang/details-screen"
import { OwnerScreen, type ReturnInspectionInput } from "@/components/abang/owner-screen"
import {
  OwnerItemsScreen,
  type NewStoreItemInput,
  type NewStoreItemResult,
  type OwnerActionResult,
  type OwnerItemChanges,
  type ShopProfileUpdateResult,
} from "@/components/abang/owner-items-screen"
import { StatusScreen } from "@/components/abang/status-screen"
import { RentalsScreen } from "@/components/abang/rentals-screen"
import { ChatScreen } from "@/components/abang/chat-screen"
import { ProfileScreen } from "@/components/abang/profile-screen"
import { RatingsHistoryScreen } from "@/components/abang/ratings-history-screen"

export function RentalApp({
  initialUser,
  initialItems = [],
  initialRequests = [],
  initialNotifications = [],
  initialReceivedReviews = [],
  initialShopRating,
}: {
  initialUser: SampleUser | null
  initialItems?: Item[]
  initialRequests?: RentalRequest[]
  initialNotifications?: Notification[]
  initialReceivedReviews?: RentalReview[]
  initialShopRating?: ShopRatingSummary
}) {
  const router = useRouter()
  const user = initialUser
  const [screen, setScreen] = useState<Screen>(
    initialUser?.type === "owner" ? "owner-items" : initialUser ? "search" : "sign-in",
  )
  const [items, setItems] = useState<Item[]>(initialItems)
  const [searchQuery, setSearchQuery] = useState("")
  const [searchMode, setSearchMode] = useState<SearchMode>("items")
  const [detailReturnScreen, setDetailReturnScreen] = useState<"search" | "search-results">("search")
  const [selectedItem, setSelectedItem] = useState<Item | null>(null)
  const [requests, setRequests] = useState<RentalRequest[]>(initialRequests)
  const [notifications, setNotifications] = useState<Notification[]>(initialNotifications)
  const [receivedReviews, setReceivedReviews] = useState<RentalReview[]>(initialReceivedReviews)
  const [shopRating, setShopRating] = useState<ShopRatingSummary>(initialShopRating ?? { average: 0, count: 0 })
  const [shopDescription, setShopDescription] = useState(initialUser?.storeDescription ?? "")
  const { mutate: mutateOverview } = useSWR<RentalOverview>(
    user && screen !== "sign-in" ? `rental-overview:${user.email}` : null,
    async () => {
      const result = await refreshRentalOverview()
      if (!result.success) throw new Error(result.error)
      return result.overview
    },
    {
      fallbackData: {
        requests: initialRequests,
        notifications: initialNotifications,
        receivedReviews: initialReceivedReviews,
        shopRating: initialShopRating,
      },
      refreshInterval: user && screen !== "sign-in" ? 8_000 : 0,
      revalidateOnMount: false,
      revalidateOnFocus: Boolean(user),
      revalidateOnReconnect: Boolean(user),
      dedupingInterval: 3_000,
      onSuccess: (overview) => {
        setRequests(overview.requests)
        setNotifications(overview.notifications)
        setReceivedReviews(overview.receivedReviews)
        if (overview.shopRating) setShopRating(overview.shopRating)
      },
    },
  )
  const { mutate: mutateCatalog } = useSWR<Item[]>(
    user && screen !== "sign-in" ? `store-catalog:${user.email}` : null,
    async () => {
      const result = await refreshStoreCatalog()
      if (!result.success) throw new Error(result.error)
      return result.items
    },
    {
      fallbackData: initialItems,
      refreshInterval: user && screen !== "sign-in" ? 10_000 : 0,
      revalidateOnMount: false,
      revalidateOnFocus: Boolean(user),
      revalidateOnReconnect: Boolean(user),
      dedupingInterval: 3_000,
      keepPreviousData: true,
      onSuccess: (catalog) => {
        setItems(catalog)
        setSelectedItem((previous) => previous ? catalog.find((item) => item.id === previous.id) ?? previous : previous)
      },
    },
  )
  const rentalAttemptRef = useRef<{ key: string; id: string } | null>(null)
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const [justSubmitted, setJustSubmitted] = useState(false)
  const [isSubmittingRequest, setIsSubmittingRequest] = useState(false)
  const [actionError, setActionError] = useState("")
  const [signOutError, setSignOutError] = useState("")

  async function handleSignOut() {
    setSignOutError("")

    try {
      const { error } = await authClient.signOut()
      if (error) {
        setSignOutError("We couldn't sign you out. Please try again.")
        return
      }

      setSelectedItem(null)
      setRequests([])
      setNotifications([])
      setReceivedReviews([])
      setShopRating({ average: 0, count: 0 })
      setShopDescription("")
      setActiveRequestId(null)
      setJustSubmitted(false)
      setActionError("")
      setScreen("sign-in")
      router.refresh()
    } catch {
      setSignOutError("We couldn't sign you out. Please try again.")
    }
  }

  function handleNavigate(tab: AppTab) {
    setJustSubmitted(false)
    setActionError("")
    if (tab === "home") setScreen(user?.type === "owner" ? "owner-items" : "search")
    if (tab === "rentals") setScreen(user?.type === "owner" ? "owner-requests" : "rentals")
    if (tab === "chat") setScreen("chat")
    if (tab === "shop" && user?.type === "owner") setScreen("owner-items")
    if (tab === "profile") setScreen("profile")
  }

  function handleSearch(query: string, mode: SearchMode) {
    setActionError("")
    if (user?.type === "owner") {
      setScreen("owner-items")
      return
    }
    setSearchQuery(query.trim())
    setSearchMode(mode)
    setScreen("search-results")
  }

  function handleSelectItem(item: Item) {
    setActionError("")
    setDetailReturnScreen(screen === "search-results" ? "search-results" : "search")
    setSelectedItem(item)
    setScreen("details")
  }

  async function handleUpdateItem(
    id: string,
    changes: OwnerItemChanges,
  ) {
    setActionError("")

    try {
      const result = await updateOwnerStoreItem(id, changes)
      if (!result.success) {
        setActionError(result.error)
        return result
      }

      setItems((previous) => previous.map((item) => item.id === id ? { ...item, ...changes } : item))
      setSelectedItem((previous) => previous?.id === id ? { ...previous, ...changes } : previous)
      void mutateCatalog()
      return result
    } catch {
      const error = "We couldn't save this dress. Please try again."
      setActionError(error)
      return { success: false as const, error }
    }
  }

  async function handlePreviewDamage(id: string, units: number) {
    setActionError("")
    try {
      const result = await previewOwnerStoreItemDamage(id, units)
      if (!result.success) {
        setActionError(result.error)
        return result
      }
      return result
    } catch {
      const error = "We couldn't preview this damage report. Please try again."
      setActionError(error)
      return { success: false as const, error }
    }
  }

  async function handleReportDamage(id: string, input: DamageReportInput) {
    setActionError("")
    try {
      const result = await reportOwnerStoreItemDamage({ itemId: id, ...input })
      if (!result.success) {
        setActionError(result.error)
        return result
      }
      void mutateCatalog()
      return result
    } catch {
      const error = "We couldn't save this damage report. Please try again."
      setActionError(error)
      return { success: false as const, error }
    }
  }

  async function handleCreateItem(input: NewStoreItemInput): Promise<NewStoreItemResult> {
    setActionError("")
    const formData = new FormData()
    formData.append("name", input.name)
    formData.append("description", input.description)
    formData.append("category", input.category)
    formData.append("pricePerDay", String(input.pricePerDay))
    formData.append("inventoryCount", String(input.inventoryCount))
    formData.append("file", input.photo)
    formData.append("clientRequestId", input.clientRequestId)

    try {
      const response = await fetch("/api/store-items", { method: "POST", body: formData })
      const result = await response.json().catch(() => ({})) as { item?: unknown; error?: string }
      if (!response.ok || !result.item || typeof result.item !== "object") {
        const error = result.error || "We couldn't add this dress. Please try again."
        setActionError(error)
        return { success: false, error }
      }

      const item = result.item as Item
      setItems((previous) => [item, ...previous.filter((existing) => existing.id !== item.id)])
      void mutateCatalog()
      return { success: true, item }
    } catch {
      const error = "We couldn't add this dress. Please try again."
      setActionError(error)
      return { success: false, error }
    }
  }

  async function handleRemoveItem(id: string): Promise<OwnerActionResult> {
    setActionError("")
    try {
      const result = await removeOwnerStoreItem(id)
      if (!result.success) {
        setActionError(result.error)
        return result
      }
      setItems((previous) => previous.filter((item) => item.id !== id))
      setSelectedItem((previous) => previous?.id === id ? null : previous)
      void mutateCatalog()
      return { success: true }
    } catch {
      const error = "We couldn't remove this dress. Please try again."
      setActionError(error)
      return { success: false, error }
    }
  }

  async function handleUpdateShopDescription(description: string): Promise<ShopProfileUpdateResult> {
    try {
      const result = await updateOwnerShopDescription(description)
      if (!result.success) return result
      setShopDescription(result.storeDescription)
      return result
    } catch {
      return { success: false, error: "We couldn't update your shop description. Please try again." }
    }
  }

  function applyOverview(overview: RentalOverview) {
    setRequests(overview.requests)
    setNotifications(overview.notifications)
    setReceivedReviews(overview.receivedReviews)
    if (overview.shopRating) setShopRating(overview.shopRating)
    void mutateOverview({ ...overview, shopRating: overview.shopRating ?? shopRating }, { revalidate: false })
  }

  async function handleMarkNotificationRead(id: string) {
    setActionError("")
    try {
      const result = await markNotificationRead(id)
      if (!result.success) {
        setActionError(result.error)
        return
      }
      applyOverview(result.overview)
    } catch {
      setActionError("We couldn't update this notification. Please try again.")
    }
  }

  async function handleMarkAllNotificationsRead() {
    setActionError("")
    try {
      const result = await markAllNotificationsRead()
      if (!result.success) {
        setActionError(result.error)
        return
      }
      applyOverview(result.overview)
    } catch {
      setActionError("We couldn't update your notifications. Please try again.")
    }
  }

  async function handleSendMessage(requestId: string, text: string): Promise<boolean> {
    if (!user) return false
    const request = requests.find((entry) => entry.id === requestId)
    if (!request) {
      setActionError("Rental conversation not found.")
      return false
    }

    setActionError("")
    const clientMessageId = crypto.randomUUID()
    const optimisticMessageId = `pending:${clientMessageId}`
    const sender: RentalMessage["sender"] = user.type === "owner" ? "owner" : "renter"
    const optimisticMessage: RentalMessage = {
      id: optimisticMessageId,
      sender,
      senderName: user.name,
      text,
      sentAt: new Date().toISOString(),
    }
    setRequests((current) => current.map((entry) => entry.id === requestId
      ? { ...entry, messages: [...entry.messages, optimisticMessage] }
      : entry))

    function removeOptimisticMessage() {
      setRequests((current) => current.map((entry) => entry.id === requestId
        ? { ...entry, messages: entry.messages.filter((message) => message.id !== optimisticMessageId) }
        : entry))
    }

    try {
      const result = await sendRentalMessage({ requestId, body: text, clientMessageId })
      if (!result.success) {
        removeOptimisticMessage()
        setActionError(result.error)
        return false
      }
      setRequests((current) => current.map((entry) => entry.id === requestId
        ? { ...entry, messages: entry.messages.map((message) => message.id === optimisticMessageId ? result.message : message) }
        : entry))
      void mutateOverview()
      return true
    } catch {
      removeOptimisticMessage()
      setActionError("We couldn't send your message. Please try again.")
      return false
    }
  }

  async function handleUploadItemPhoto(id: string, file: File) {
    setActionError("")
    const formData = new FormData()
    formData.append("itemId", id)
    formData.append("file", file)

    try {
      const response = await fetch("/api/store-items/photo", {
        method: "POST",
        body: formData,
      })
      const result = await response.json().catch(() => ({})) as { imageUrl?: unknown; error?: string }
      if (!response.ok || typeof result.imageUrl !== "string") {
        const error = result.error || "We couldn't upload this photo. Please try again."
        setActionError(error)
        return { success: false as const, error }
      }

      const changes = { image: result.imageUrl }
      setItems((previous) => previous.map((item) => item.id === id ? { ...item, ...changes } : item))
      setSelectedItem((previous) => previous?.id === id ? { ...previous, ...changes } : previous)
      void mutateCatalog()
      return { success: true as const }
    } catch {
      const error = "We couldn't upload this photo. Please try again."
      setActionError(error)
      return { success: false as const, error }
    }
  }

  async function handleSubmitRequest(startDate: string, endDate: string) {
    if (!selectedItem || !user || isSubmittingRequest) return
    setActionError("")
    setIsSubmittingRequest(true)
    const attemptKey = `${selectedItem.id}:${startDate}:${endDate}`
    if (rentalAttemptRef.current?.key !== attemptKey) {
      rentalAttemptRef.current = { key: attemptKey, id: crypto.randomUUID() }
    }

    try {
      const result = await createRentalRequest({
        itemId: selectedItem.id,
        startDate,
        endDate,
        clientRequestId: rentalAttemptRef.current.id,
      })
      if (!result.success) {
        setActionError(result.error)
        void mutateCatalog()
        return
      }
      rentalAttemptRef.current = null
      applyOverview({
        requests: [result.request, ...requests.filter((request) => request.id !== result.request.id)],
        notifications,
        receivedReviews,
        shopRating,
      })
      void mutateOverview()

      setActiveRequestId(result.requestId)
      setJustSubmitted(true)
      setScreen("status")
    } catch {
      setActionError("We couldn't submit your rental request. Please try again.")
    } finally {
      setIsSubmittingRequest(false)
    }
  }

  async function updateStatus(id: string, decision: "approve" | "decline"): Promise<boolean> {
    setActionError("")
    const previousRequest = requests.find((request) => request.id === id)
    if (!previousRequest) return false
    const previousStatus = previousRequest.status
    const optimisticStatus = decision === "approve" ? "Approved" : "Declined"
    setRequests((current) => current.map((request) => request.id === id
      ? { ...request, status: optimisticStatus }
      : request))

    function rollbackStatus() {
      setRequests((current) => current.map((request) => request.id === id && request.status === optimisticStatus
        ? { ...request, status: previousStatus }
        : request))
    }

    try {
      const result = await updateRentalRequestStatus(id, decision)
      if (!result.success) {
        rollbackStatus()
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      rollbackStatus()
      setActionError("We couldn't update the rental request. Please try again.")
      return false
    }
  }

  async function handleMarkReady(id: string): Promise<boolean> {
    setActionError("")
    try {
      const result = await markRentalReadyForPickup(id)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't prepare this item for pickup. Please try again.")
      return false
    }
  }

  async function handleConfirmPickup(id: string): Promise<boolean> {
    setActionError("")
    try {
      const result = await confirmRentalPickup(id)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't confirm this pickup. Please try again.")
      return false
    }
  }

  async function handleCancel(id: string, reason: string): Promise<boolean> {
    setActionError("")
    try {
      const result = await cancelRentalRequest(id, reason)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't cancel this reservation. Please try again.")
      return false
    }
  }

  async function handleRecordReturn(id: string): Promise<boolean> {
    setActionError("")
    try {
      const result = await recordRentalReturn(id)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't record this return. Please try again.")
      return false
    }
  }

  async function handleSubmitInspection(id: string, inspection: ReturnInspectionInput): Promise<boolean> {
    setActionError("")
    try {
      const result = await submitReturnInspection(id, inspection)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't save the return inspection. Please try again.")
      return false
    }
  }

  async function handleCompleteClearance(id: string): Promise<boolean> {
    setActionError("")
    try {
      const result = await completeRentalClearance(id, true)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't complete this rental. Please try again.")
      return false
    }
  }

  async function handleUpdateCompletedRental(
    id: string,
    action: "archive" | "restore" | "delete",
  ): Promise<boolean> {
    setActionError("")
    try {
      const result = await updateOwnerCompletedRentalHistory(id, action)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't update this rental. Please try again.")
      return false
    }
  }

  async function handleSetChatArchived(requestId: string, archived: boolean): Promise<boolean> {
    setActionError("")
    try {
      const result = await setRenterChatArchived(requestId, archived)
      if (!result.success) {
        setActionError(result.error)
        return false
      }
      applyOverview(result.overview)
      return true
    } catch {
      setActionError("We couldn't update this chat. Please try again.")
      return false
    }
  }

  async function handleSubmitReview(requestId: string, rating: number, comment: string) {
    setActionError("")

    try {
      const result = await submitRentalReview({ requestId, rating, comment })
      if (!result.success) {
        setActionError(result.error)
        return result
      }
      applyOverview(result.overview)
      const reviewedItem = result.item
      if (reviewedItem) {
        setItems((previous) => previous.map((item) => item.id === reviewedItem.id ? reviewedItem : item))
        setSelectedItem((previous) => previous?.id === reviewedItem.id ? reviewedItem : previous)
      }
      return { success: true as const }
    } catch {
      const error = "We couldn't save your review. Please try again."
      setActionError(error)
      return { success: false as const, error }
    }
  }

  const visibleRequests = requests
  const activeRequest = visibleRequests.find((request) => request.id === activeRequestId) ?? visibleRequests[0] ?? null
  const pendingCount = visibleRequests.filter((request) => request.status === "Pending Approval").length

  if (!user || screen === "sign-in") {
    return (
      <AppShell screen="sign-in" showNavigation={false}>
        <SignInScreen />
      </AppShell>
    )
  }

  const isOwner = user.type === "owner"

  return (
    <AppShell
      screen={screen}
      accountType={user.type}
      pendingCount={pendingCount}
      onNavigate={handleNavigate}
    >
      {screen === "search" && !isOwner ? (
      <SearchScreen
        items={items}
        notifications={notifications}
        onSearch={handleSearch}
        onSelectItem={handleSelectItem}
        onMarkNotificationRead={handleMarkNotificationRead}
        onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
      />
    ) : null}

      {screen === "search-results" && !isOwner ? (
      <SearchResultsScreen
        key={`${searchMode}:${searchQuery}`}
        items={items}
        query={searchQuery}
        mode={searchMode}
        onBack={() => setScreen("search")}
        onSearch={handleSearch}
        onSelectItem={handleSelectItem}
      />
    ) : null}

    {actionError && screen !== "details" ? (
        <p role="alert" className="mx-4 mt-3 rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}

      {screen === "details" && selectedItem ? (
        <DetailsScreen
          item={selectedItem}
        onBack={() => setScreen(detailReturnScreen)}
          onSubmit={handleSubmitRequest}
          submitting={isSubmittingRequest}
          submitError={actionError}
        />
      ) : null}

      {screen === "rentals" ? (
        <RentalsScreen
          requests={visibleRequests}
          items={items}
          onSelectRequest={(request) => {
            setActiveRequestId(request.id)
            setJustSubmitted(false)
            setScreen("status")
          }}
          onBrowseItems={() => handleSearch("", "items")}
        />
      ) : null}

      {screen === "owner-requests" ? (
        <OwnerScreen
          requests={visibleRequests}
          onApprove={(id) => updateStatus(id, "approve")}
          onDecline={(id) => updateStatus(id, "decline")}
          onMarkReady={handleMarkReady}
          onConfirmPickup={handleConfirmPickup}
          onCancel={handleCancel}
          onRecordReturn={handleRecordReturn}
          onSubmitInspection={handleSubmitInspection}
          onCompleteClearance={handleCompleteClearance}
          onUpdateCompletedRental={handleUpdateCompletedRental}
          onSubmitReview={handleSubmitReview}
          onSendMessage={handleSendMessage}
          notifications={notifications}
          onMarkNotificationRead={handleMarkNotificationRead}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          actionError={actionError}
          onClearActionError={() => setActionError("")}
        />
      ) : null}

      {screen === "owner-items" ? (
        <OwnerItemsScreen
          shopName={user.org || "Your shop"}
          shopDescription={shopDescription}
          shopRating={shopRating}
          onUpdateShopDescription={handleUpdateShopDescription}
          notifications={notifications}
          onMarkNotificationRead={handleMarkNotificationRead}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          items={items.filter((item) => item.store === user.org)}
          onUpdateItem={handleUpdateItem}
          onUploadPhoto={handleUploadItemPhoto}
          onCreateItem={handleCreateItem}
          onRemoveItem={handleRemoveItem}
          onPreviewDamage={handlePreviewDamage}
          onReportDamage={handleReportDamage}
          onViewRentals={() => setScreen("owner-requests")}
        />
      ) : null}

      {screen === "status" ? (
        <StatusScreen
          request={activeRequest}
          item={activeRequest ? items.find((entry) => entry.id === activeRequest.itemId) : undefined}
          justSubmitted={justSubmitted}
          onBackToItems={() => {
            const returnToHome = justSubmitted
            setJustSubmitted(false)
            setScreen(returnToHome ? "search" : "rentals")
          }}
          onSendMessage={(text) => activeRequest ? handleSendMessage(activeRequest.id, text) : Promise.resolve(false)}
          onSubmitReview={handleSubmitReview}
          onCancel={handleCancel}
        />
      ) : null}

      {screen === "chat" ? (
        <ChatScreen
          requests={visibleRequests}
          accountType={user.type}
          onSendMessage={handleSendMessage}
          onSetChatArchived={handleSetChatArchived}
          onOpenRequest={(request) => {
            setActiveRequestId(request.id)
            setJustSubmitted(false)
            setScreen(isOwner ? "owner-requests" : "status")
          }}
          onBrowseItems={() => handleSearch("", "items")}
        />
      ) : null}

      {screen === "profile" ? (
        <ProfileScreen
          user={user}
          requests={visibleRequests}
          items={items}
          receivedReviews={receivedReviews}
          onOpenRatingHistory={() => setScreen("ratings-history")}
          onManageItems={() => setScreen("owner-items")}
          onOpenRentals={() => setScreen(isOwner ? "owner-requests" : "rentals")}
          onSignOut={handleSignOut}
          signOutError={signOutError}
        />
      ) : null}

      {screen === "ratings-history" ? (
        <RatingsHistoryScreen
          reviews={receivedReviews}
          onBack={() => setScreen("profile")}
        />
      ) : null}
    </AppShell>
  )
}
