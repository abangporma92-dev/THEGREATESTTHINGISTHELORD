"use client"

import { useEffect, useRef, useState } from "react"
import { AlertTriangle, Archive, ArchiveRestore, LoaderCircle, Star, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { NotificationCenter } from "./notification-center"
import { StatusBadge } from "./ui"
import { RentalReviewForm } from "./rental-review-form"
import { formatDateRange, type Notification, type RentalRequest, type RentalStatus, type ReturnCondition } from "@/lib/abang"
import {
  RETURN_CONDITION_LABELS,
  RETURN_CONDITIONS,
  formatManilaDate,
  formatManilaDateTime,
  isMessagingOpen,
} from "@/lib/rental-lifecycle"

type ReviewSubmitResult = { success: true } | { success: false; error: string }

export type ReturnInspectionInput = {
  condition: ReturnCondition
  componentsComplete: boolean
  missingComponents: string
  damageDescription: string
  notes: string
  rentable: boolean
  cleaningRequired: boolean
}

type FilterKey =
  | "active"
  | "Pending Approval"
  | "Approved"
  | "Ready for Pickup"
  | "Ongoing"
  | "Overdue"
  | "Returned"
  | "Clearance"
  | "Completed"
  | "closed"
  | "archived"

const CLOSED_STATUSES: RentalStatus[] = ["Declined", "Cancelled"]

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: "active", label: "All active" },
  { key: "Pending Approval", label: "Pending Requests" },
  { key: "Approved", label: "Approved Reservations" },
  { key: "Ready for Pickup", label: "Ready for Pickup" },
  { key: "Ongoing", label: "Ongoing Rentals" },
  { key: "Overdue", label: "Overdue Rentals" },
  { key: "Returned", label: "Returned Items" },
  { key: "Clearance", label: "Awaiting Clearance" },
  { key: "Completed", label: "Completed Rentals" },
  { key: "closed", label: "Declined & Cancelled" },
  { key: "archived", label: "Archived" },
]

type ConfirmationKind = "pickup" | "return" | "cancel" | "clearance" | "delete"

function matchesFilter(request: RentalRequest, filter: FilterKey) {
  if (filter === "archived") return request.ownerArchived && request.status === "Completed"
  if (request.ownerArchived && request.status === "Completed") return false
  if (filter === "active") return !CLOSED_STATUSES.includes(request.status) && request.status !== "Completed"
  if (filter === "closed") return CLOSED_STATUSES.includes(request.status)
  return request.status === filter
}

export function OwnerScreen({
  requests,
  onApprove,
  onDecline,
  onMarkReady,
  onConfirmPickup,
  onCancel,
  onRecordReturn,
  onSubmitInspection,
  onCompleteClearance,
  onUpdateCompletedRental,
  onSubmitReview,
  onSendMessage,
  notifications,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  actionError = "",
  onClearActionError,
}: {
  requests: RentalRequest[]
  notifications: Notification[]
  actionError?: string
  onClearActionError?: () => void
  onMarkNotificationRead: (id: string) => void | Promise<void>
  onMarkAllNotificationsRead: () => void | Promise<void>
  onApprove: (id: string) => Promise<boolean>
  onDecline: (id: string) => Promise<boolean>
  onMarkReady: (id: string) => Promise<boolean>
  onConfirmPickup: (id: string, unitId: string) => Promise<boolean>
  onCancel: (id: string, reason: string) => Promise<boolean>
  onRecordReturn: (id: string) => Promise<boolean>
  onSubmitInspection: (id: string, inspection: ReturnInspectionInput) => Promise<boolean>
  onCompleteClearance: (id: string) => Promise<boolean>
  onUpdateCompletedRental: (id: string, action: "archive" | "restore" | "delete") => Promise<boolean>
  onSubmitReview: (requestId: string, rating: number, comment: string) => Promise<ReviewSubmitResult>
  onSendMessage: (id: string, text: string) => Promise<boolean>
}) {
  const [filter, setFilter] = useState<FilterKey>("active")
  const [confirmation, setConfirmation] = useState<{ kind: ConfirmationKind; request: RentalRequest } | null>(null)
  const [pickupUnit, setPickupUnit] = useState("")
  const [cancelReason, setCancelReason] = useState("")
  const [isConfirming, setIsConfirming] = useState(false)
  const [pendingStatusId, setPendingStatusId] = useState<string | null>(null)
  const [pendingActionId, setPendingActionId] = useState<string | null>(null)
  const confirmationDialogRef = useRef<HTMLDialogElement>(null)

  const visibleRequests = requests.filter((request) => matchesFilter(request, filter))
  const pendingCount = requests.filter((request) => !request.ownerArchived && request.status === "Pending Approval").length

  useEffect(() => {
    const dialog = confirmationDialogRef.current
    if (!dialog) return
    if (confirmation && !dialog.open) dialog.showModal()
    if (!confirmation && dialog.open) dialog.close()
  }, [confirmation])

  useEffect(() => {
    if (!confirmation) setCancelReason("")
  }, [confirmation])

  async function confirmRequestAction() {
    if (!confirmation || isConfirming || (confirmation.kind === "pickup" && !pickupUnit)) return
    if (confirmation.kind === "cancel" && cancelReason.trim().length < 3) return
    setIsConfirming(true)
    try {
      const completed =
        confirmation.kind === "pickup" ? await onConfirmPickup(confirmation.request.id, pickupUnit)
          : confirmation.kind === "return" ? await onRecordReturn(confirmation.request.id)
            : confirmation.kind === "cancel" ? await onCancel(confirmation.request.id, cancelReason.trim())
              : confirmation.kind === "clearance" ? await onCompleteClearance(confirmation.request.id)
                : await onUpdateCompletedRental(confirmation.request.id, "delete")
      if (completed) {
        setConfirmation(null)
        confirmationDialogRef.current?.close()
      }
    } finally {
      setIsConfirming(false)
    }
  }

  async function updateRequestStatus(requestId: string, decision: "approve" | "decline") {
    if (pendingStatusId) return
    setPendingStatusId(requestId)
    try {
      await (decision === "approve" ? onApprove(requestId) : onDecline(requestId))
    } finally {
      setPendingStatusId(null)
    }
  }

  async function runSingleAction(requestId: string, action: () => Promise<boolean>) {
    if (pendingActionId) return
    setPendingActionId(requestId)
    try {
      await action()
    } finally {
      setPendingActionId(null)
    }
  }

  function closeOnBackdrop(event: React.MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget) confirmationDialogRef.current?.close()
  }

  function openConfirmation(kind: ConfirmationKind, request: RentalRequest) {
    onClearActionError?.()
    setPickupUnit("")
    setConfirmation({ kind, request })
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-3 py-5 sm:px-6 sm:py-8">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3 sm:mb-6">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground sm:text-2xl">
            Rental management
          </h1>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground sm:text-sm">
            Track every reservation from approval through pickup, return inspection, clearance, and completion.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <NotificationCenter
            notifications={notifications}
            onMarkRead={onMarkNotificationRead}
            onMarkAllRead={onMarkAllNotificationsRead}
          />
          <span className="rounded-full bg-primary/10 px-2.5 py-1 text-[10px] font-semibold text-primary sm:px-3 sm:text-sm">
            {pendingCount} pending
          </span>
        </div>
      </header>

      <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Filter rentals by lifecycle stage">
        {FILTERS.map((option) => {
          const count = requests.filter((request) => matchesFilter(request, option.key)).length
          const active = filter === option.key
          return (
            <button
              key={option.key}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(option.key)}
              className={cn(
                "shrink-0 rounded-full border px-3 py-1.5 text-[10px] font-semibold transition-colors",
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label} <span className="opacity-70">({count})</span>
            </button>
          )
        })}
      </div>

      {visibleRequests.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-card p-10 text-center">
          <p className="text-sm font-medium text-foreground">Nothing in this section</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {requests.length === 0
              ? "Requests submitted by customers will appear here."
              : "Rentals will appear here as they move through the lifecycle."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-4">
          {visibleRequests.map((req) => (
            <li key={req.id} className="@container min-w-0 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="break-words font-semibold text-card-foreground">{req.itemName}</h2>
                  <p className="text-sm text-muted-foreground">{req.store}</p>
                  {req.unitCode ? <p className="mt-1 font-mono text-xs font-semibold">Dress: {req.unitCode}</p> : null}
                  {req.needsUnitReconciliation ? <p role="alert" className="mt-1 text-xs text-destructive">Identify this older rental’s physical dress in Shop → Inventory first.</p> : null}
                </div>
                <StatusBadge status={req.status} />
              </div>

              <dl className="mt-4 grid gap-2 text-sm @sm:grid-cols-2">
                <InfoCell label="Customer" value={req.customerName} />
                <div className="flex min-w-0 flex-col gap-1 rounded-lg bg-muted/60 px-3 py-2 @sm:block @sm:space-y-0.5">
                  <dt className="text-muted-foreground">Renter rating</dt>
                  <dd className="flex items-center gap-1.5 break-words font-medium text-foreground">
                    {req.renterRatingCount ? (
                      <>
                        <Star aria-hidden="true" className="size-3.5 fill-amber-500 text-amber-500" />
                        <span>{req.renterRatingAverage.toFixed(1)}</span>
                        <span className="text-muted-foreground">({req.renterRatingCount} {req.renterRatingCount === 1 ? "rating" : "ratings"})</span>
                      </>
                    ) : "No ratings yet"}
                  </dd>
                </div>
                <InfoCell label="Rental period" value={formatDateRange(req.startDate, req.endDate)} />
                <InfoCell
                  label="Return deadline"
                  value={req.returnDeadline ? `${formatManilaDate(req.returnDeadline)} · 11:59 PM Manila` : formatManilaDate(req.endDate)}
                />
                {req.approvedAt ? <InfoCell label="Approved" value={formatManilaDateTime(req.approvedAt)} /> : null}
                {req.readyForPickupAt ? <InfoCell label="Ready for pickup" value={formatManilaDateTime(req.readyForPickupAt)} /> : null}
                {req.pickedUpAt ? <InfoCell label="Actual pickup" value={formatManilaDateTime(req.pickedUpAt)} /> : null}
                {req.returnedAt ? (
                  <InfoCell
                    label={req.returnedEarly ? "Actual return (early)" : "Actual return"}
                    value={formatManilaDateTime(req.returnedAt)}
                  />
                ) : null}
                {req.clearedAt ? <InfoCell label="Cleared" value={formatManilaDateTime(req.clearedAt)} /> : null}
              </dl>

              {req.inventoryConflict ? (
                <div role="alert" className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                    <AlertTriangle aria-hidden="true" className="size-3.5" />
                    Inventory shortage affecting this reservation
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    Only {req.inventoryConflict.availableUnits} rentable {req.inventoryConflict.availableUnits === 1 ? "unit is" : "units are"} free, but {req.inventoryConflict.requiredUnits} overlapping {req.inventoryConflict.requiredUnits === 1 ? "reservation needs" : "reservations need"} units for {formatDateRange(req.startDate, req.endDate)}. Existing reservations were not cancelled automatically. Resolve the shortage before pickup; you may pause new rentals in the meantime.
                  </p>
                </div>
              ) : null}

              {req.status === "Overdue" ? (
                <div className="mt-4 rounded-xl border border-rose-500/25 bg-rose-500/5 p-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-700">
                    <AlertTriangle aria-hidden="true" className="size-3.5" />
                    Overdue · item is still outside the shop
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    The return deadline passed on {formatManilaDate(req.returnDeadline)}. This unit stays unavailable and counted as overdue until it is physically returned.
                  </p>
                  {req.scheduleConflict ? (
                    <p className="mt-2 rounded-lg bg-card px-3 py-2 text-[11px] font-medium text-rose-700">
                      Conflict alert: the units free while this rental is overdue cannot cover all upcoming reservations ({req.scheduleConflict}). Resolve the conflict with the renter before that pickup — existing reservations were not cancelled automatically.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {req.status === "Cancelled" ? (
                <div className="mt-4 rounded-xl border border-border bg-muted/60 p-3">
                  <p className="text-xs font-semibold text-foreground">
                    Cancelled by {req.cancelledByRole === "renter" ? "renter" : "shop"}{req.cancelledAt ? ` on ${formatManilaDateTime(req.cancelledAt)}` : ""}
                  </p>
                  {req.cancellationReason ? (
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">Reason: {req.cancellationReason}</p>
                  ) : null}
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">The inventory commitment for this reservation was released.</p>
                </div>
              ) : null}

              {req.returnCondition ? (
                <div className="mt-4 rounded-xl border border-border bg-background/60 p-3">
                  <p className="text-xs font-semibold text-foreground">Return inspection summary</p>
                  <dl className="mt-2 grid gap-2 text-[11px] @sm:grid-cols-2">
                    <SummaryCell label="Condition" value={RETURN_CONDITION_LABELS[req.returnCondition]} />
                    <SummaryCell
                      label="Components"
                      value={req.componentsComplete === null ? "—" : req.componentsComplete ? "Complete" : `Missing: ${req.missingComponents || "not listed"}`}
                    />
                    <SummaryCell
                      label="Fit to rent again"
                      value={req.rentableAfterInspection === null ? "Pending" : req.cleaningRequired ? "Cleaning required" : req.rentableAfterInspection ? "Yes — returns to available stock after clearance" : "No — stays unavailable as damaged stock"}
                    />
                    {req.inspectedAt ? <SummaryCell label="Inspected" value={formatManilaDateTime(req.inspectedAt)} /> : null}
                    {req.damageDescription ? <SummaryCell label="Damage" value={req.damageDescription} wide /> : null}
                    {req.inspectionNotes ? <SummaryCell label="Notes" value={req.inspectionNotes} wide /> : null}
                  </dl>
                </div>
              ) : null}

              {req.history.length > 0 ? (
                <details className="mt-4 rounded-xl border border-border bg-background/60 p-3">
                  <summary className="cursor-pointer text-xs font-semibold text-foreground">Status history ({req.history.length})</summary>
                  <ol className="mt-2 flex flex-col gap-2">
                    {req.history.map((event) => (
                      <li key={event.id} className="text-[11px] leading-relaxed text-muted-foreground">
                        <span className="font-semibold text-foreground">{event.toStatus}</span>
                        {" · "}
                        {formatManilaDateTime(event.createdAt)}
                        {" · "}
                        {event.changedByRole === "system" ? "System" : event.changedByRole === "owner" ? "Shop owner" : "Renter"}
                        {event.note ? ` — ${event.note}` : ""}
                      </li>
                    ))}
                  </ol>
                </details>
              ) : null}

              <div className="mt-4 rounded-xl border border-border bg-background/60 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Messages with renter</p>
                <div className="mt-2 space-y-2">
                  {req.messages.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Ask a question before approving.</p>
                  ) : req.messages.map((message) => (
                    <div key={message.id} className={`min-w-0 rounded-lg px-3 py-2 text-sm ${message.sender === "owner" ? "ml-6 bg-primary/10" : "mr-6 bg-muted"}`}>
                      <p className="break-words font-medium text-foreground">{message.senderName}</p>
                      <p className="break-words text-foreground">{message.text}</p>
                    </div>
                  ))}
                </div>
                {isMessagingOpen(req.status) ? (
                  <MessageComposer requestId={req.id} onSend={(text) => onSendMessage(req.id, text)} />
                ) : null}
              </div>

              {req.status === "Pending Approval" ? (
                <div className="mt-4 flex flex-col gap-2 @sm:flex-row">
                  <Button
                    size="lg"
                    className="@sm:flex-1"
                    onClick={() => void updateRequestStatus(req.id, "approve")}
                    disabled={pendingStatusId !== null || req.messages.length === 0}
                    aria-busy={pendingStatusId === req.id}
                    title={req.messages.length === 0 ? "Send or receive a message before approving" : undefined}
                  >
                    {pendingStatusId === req.id ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
                    {pendingStatusId === req.id ? "Approving..." : req.messages.length === 0 ? "Message renter first" : "Approve request"}
                  </Button>
                  <Button
                    size="lg"
                    variant="destructive"
                    className="@sm:flex-1"
                    onClick={() => void updateRequestStatus(req.id, "decline")}
                    disabled={pendingStatusId !== null}
                    aria-busy={pendingStatusId === req.id}
                  >
                    {pendingStatusId === req.id ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
                    {pendingStatusId === req.id ? "Declining..." : "Decline request"}
                  </Button>
                </div>
              ) : req.status === "Approved" ? (
                <div className="mt-4 rounded-xl bg-secondary/60 p-3">
                  <p className="text-xs font-semibold text-foreground">Reservation approved · not yet handed over</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    The item is reserved for {formatDateRange(req.startDate, req.endDate)}. Scheduled pickup: {formatManilaDate(req.startDate)} (Asia/Manila). You may prepare it early, but actual pickup can only be confirmed on or after the scheduled pickup date and before the agreed end date. Use Cancel Reservation if the booking cannot proceed.
                  </p>
                  <div className="mt-3 flex flex-col gap-2 @sm:flex-row">
                    <Button
                      type="button"
                      size="sm"
                      className="@sm:flex-1"
                      onClick={() => void runSingleAction(req.id, () => onMarkReady(req.id))}
                      disabled={pendingActionId !== null}
                      aria-busy={pendingActionId === req.id}
                    >
                      {pendingActionId === req.id ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
                      {pendingActionId === req.id ? "Updating..." : "Prepare for pickup"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="@sm:flex-1"
                      onClick={() => openConfirmation("cancel", req)}
                      disabled={pendingActionId !== null}
                    >
                      Cancel reservation
                    </Button>
                  </div>
                </div>
              ) : req.status === "Ready for Pickup" ? (
                <div className="mt-4 rounded-xl border border-teal-500/25 bg-teal-500/5 p-3">
                  <p className="text-xs font-semibold text-foreground">Ready for pickup · waiting for collection</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    The renter was notified. Preparing the dress early is allowed, but confirm pickup only when the renter physically receives it on or after the scheduled pickup date. That moves the rental to Ongoing and records the actual pickup time.
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    Scheduled pickup: {formatManilaDate(req.startDate)} (Asia/Manila). Agreed rental period: {formatDateRange(req.startDate, req.endDate)}.
                  </p>
                  {req.pickupScheduleReason ? (
                    <p role="alert" className="mt-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-[11px] font-medium leading-relaxed text-rose-700">
                      {req.pickupScheduleReason}
                    </p>
                  ) : null}
                  {req.pickupBlockedReason ? (
                    <p role="alert" className="mt-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-[11px] font-medium leading-relaxed text-rose-700">
                      {req.pickupBlockedReason}
                    </p>
                  ) : null}
                  <div className="mt-3 flex flex-col gap-2 @sm:flex-row">
                    <Button
                      type="button"
                      size="sm"
                      className="@sm:flex-1"
                      onClick={() => openConfirmation("pickup", req)}
                      disabled={Boolean(req.pickupScheduleReason ?? req.pickupBlockedReason)}
                      title={req.pickupScheduleReason ?? req.pickupBlockedReason ?? undefined}
                    >
                      {req.pickupScheduleReason
                        ? "Pickup not available on this date"
                        : req.pickupBlockedReason
                          ? "Pickup blocked until a unit is free"
                          : "Confirm item pickup"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="@sm:flex-1"
                      onClick={() => openConfirmation("cancel", req)}
                    >
                      Cancel reservation
                    </Button>
                  </div>
                </div>
              ) : req.status === "Ongoing" || req.status === "Overdue" ? (
                <div className={cn("mt-4 rounded-xl p-3", req.status === "Overdue" ? "border border-rose-500/25 bg-rose-500/5" : "bg-secondary/60")}>
                  <p className="text-xs font-semibold text-foreground">
                    {req.status === "Overdue" ? "Overdue · record the return when it arrives" : "Rental in progress"}
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {req.pickedUpAt ? `Picked up ${formatManilaDateTime(req.pickedUpAt)}. ` : ""}
                    Record the return when the item is physically back. You will inspect its condition before clearance.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    className="mt-3 w-full"
                    onClick={() => openConfirmation("return", req)}
                    disabled={req.needsUnitReconciliation}
                  >
                    Record item return
                  </Button>
                </div>
              ) : req.status === "Returned" ? (
                <div className="mt-4 rounded-xl border border-sky-500/25 bg-sky-500/5 p-3">
                  <p className="text-xs font-semibold text-foreground">Returned item · inspect its condition</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    Returned {req.returnedAt ? formatManilaDateTime(req.returnedAt) : "just now"}{req.returnedEarly ? " (early)" : ""}.{req.returnedEarly ? ` The agreed rental period (${formatDateRange(req.startDate, req.endDate)}) is preserved.` : ""} The unit stays inside the shop and unavailable until you complete the inspection and clearance.
                  </p>
                  {req.needsUnitReconciliation ? null : <ReturnInspectionForm
                    key={req.id}
                    pending={pendingActionId === req.id}
                    onSubmit={(inspection) => runSingleAction(req.id, () => onSubmitInspection(req.id, inspection))}
                  />}
                </div>
              ) : req.status === "Clearance" ? (
                <div className="mt-4 rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-3">
                  <p className="text-xs font-semibold text-foreground">Awaiting clearance</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {req.cleaningRequired ? "The rental can finish, but this physical dress remains unavailable until the owner confirms cleaning is complete." : req.rentableAfterInspection === false
                      ? "The item was inspected and marked not fit to rent. Completing clearance will keep one unit in damaged stock and unavailable for future bookings."
                      : "The item was inspected and marked fit to rent. Completing clearance closes the rental and releases the unit back to available stock."}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    className="mt-3 w-full"
                    onClick={() => openConfirmation("clearance", req)}
                    disabled={req.needsUnitReconciliation}
                  >
                    Confirm clearance &amp; complete rental
                  </Button>
                </div>
              ) : req.status === "Completed" ? (
                <div className="mt-4 rounded-xl border border-primary/20 bg-primary/5 p-3">
                  <p className="text-xs font-semibold text-foreground">Rental completed</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {req.cleaningRequired ? "The rental is closed. Cleaning was required; check Inventory for the current dress condition." : req.rentableAfterInspection === false
                      ? "The returned unit was marked not fit to rent and remains in damaged stock."
                      : "The rental is closed and the fit unit was released back to available stock."}
                  </p>
                  {req.renterReviewSubmitted ? (
                    <p role="status" className="mt-3 text-xs font-medium text-primary">Renter review submitted.</p>
                  ) : (
                    <RentalReviewForm
                      requestId={req.id}
                      title="Rate this renter"
                      description="Your feedback helps other store owners make informed decisions."
                      commentLabel="Feedback about the renter (optional)"
                      commentPlaceholder="Describe how the renter handled the item and the return."
                      submitLabel="Submit renter rating"
                      onSubmit={(rating, comment) => onSubmitReview(req.id, rating, comment)}
                    />
                  )}
                  <div className="mt-4 flex flex-col gap-2 @sm:flex-row">
                    <Button
                      type="button"
                      variant="outline"
                      className="@sm:flex-1"
                      onClick={() => void runSingleAction(req.id, () => onUpdateCompletedRental(req.id, req.ownerArchived ? "restore" : "archive"))}
                      disabled={pendingActionId !== null}
                      aria-busy={pendingActionId === req.id}
                    >
                      {pendingActionId === req.id ? (
                        <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" />
                      ) : req.ownerArchived ? (
                        <ArchiveRestore data-icon="inline-start" aria-hidden="true" />
                      ) : (
                        <Archive data-icon="inline-start" aria-hidden="true" />
                      )}
                      {pendingActionId === req.id ? "Updating..." : req.ownerArchived ? "Restore rental" : "Archive rental"}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      className="@sm:flex-1"
                      onClick={() => openConfirmation("delete", req)}
                      disabled={pendingActionId !== null}
                    >
                      <Trash2 data-icon="inline-start" aria-hidden="true" />
                      Delete from my history
                    </Button>
                  </div>
                </div>
              ) : req.status === "Declined" ? (
                <p className="mt-4 text-sm text-muted-foreground">
                  This request was declined. It never moved to pickup and did not hold any inventory.
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <dialog
        ref={confirmationDialogRef}
        aria-labelledby="rental-confirmation-title"
        aria-describedby="rental-confirmation-description"
        onClick={closeOnBackdrop}
        onCancel={() => setConfirmation(null)}
        onClose={() => setConfirmation(null)}
        className="m-auto w-[min(26rem,calc(100vw-24px))] rounded-2xl border border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/55"
      >
        {confirmation ? (
          <div className="p-4 sm:p-5">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              {confirmation.kind === "pickup" ? "Pickup confirmation"
                : confirmation.kind === "return" ? "Return confirmation"
                  : confirmation.kind === "cancel" ? "Cancel before pickup"
                    : confirmation.kind === "clearance" ? "Clearance confirmation"
                      : "History cleanup"}
            </p>
            <h2 id="rental-confirmation-title" className="mt-1 text-lg font-semibold tracking-tight">
              {confirmation.kind === "pickup" ? "Confirm the renter collected this item?"
                : confirmation.kind === "return" ? "Record this item as returned?"
                  : confirmation.kind === "cancel" ? "Cancel this reservation?"
                    : confirmation.kind === "clearance" ? "Complete this rental after clearance?"
                      : "Delete this rental from your history?"}
            </h2>
            <p id="rental-confirmation-description" className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {confirmation.kind === "pickup"
                ? `Confirm that the renter physically received ${confirmation.request.itemName}. The rental will move to Ongoing, the actual pickup time will be recorded, and the unit will be counted as currently rented.`
                : confirmation.kind === "return"
                  ? `Confirm that ${confirmation.request.itemName}${confirmation.request.unitCode ? " (" + confirmation.request.unitCode + ")" : ""} is physically back in the shop. The actual return date and time will be recorded and the item will move to inspection. It stays unavailable until clearance.`
                  : confirmation.kind === "cancel"
                    ? `This cancels ${confirmation.request.itemName} before pickup. Reserved inventory will be released and the renter will be notified. This cannot be undone.`
                    : confirmation.kind === "clearance"
                      ? confirmation.request.cleaningRequired ? "Complete the rental while the dress remains unavailable for cleaning." : confirmation.request.rentableAfterInspection === false
                        ? `You confirmed ${confirmation.request.itemName} is not fit to rent. Completing clearance will close the rental and add one unit to damaged stock so it stays unavailable.`
                        : `You confirmed ${confirmation.request.itemName} is fit to rent. Completing clearance will close the rental and release the unit back to available stock.`
                      : `This removes ${confirmation.request.itemName} from your shop history only. The customer's rental record, messages, and feedback remain intact.`}
            </p>
            {actionError ? (
              <p role="alert" className="mt-4 rounded-xl border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs font-medium leading-relaxed text-rose-700">
                {actionError}
              </p>
            ) : null}
            {confirmation.kind === "pickup" ? (
              <label className="mt-4 grid gap-1 text-sm font-medium">
                Select the actual physical dress
                <select value={pickupUnit} onChange={e => setPickupUnit(e.target.value)} disabled={isConfirming} className="w-full rounded-xl border border-input bg-background p-3 text-sm">
                  <option value="">Choose an available dress code</option>
                  {(confirmation.request.pickupUnits ?? []).map(u => <option value={u.id} key={u.id}>{u.code}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">Match the code on the dress you are handing to the renter. The server will verify availability again.</span>
              </label>
            ) : null}
            {confirmation.kind === "cancel" ? (
              <label htmlFor="owner-cancel-reason" className="mt-4 block text-xs font-medium text-foreground">
                Cancellation reason
                <textarea
                  id="owner-cancel-reason"
                  required
                  minLength={3}
                  maxLength={500}
                  rows={3}
                  value={cancelReason}
                  onChange={(event) => setCancelReason(event.target.value)}
                  placeholder="For example, the item is unavailable for those dates."
                  className="mt-1.5 w-full resize-y rounded-xl border border-input bg-background px-3 py-2 text-sm leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                />
              </label>
            ) : null}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => confirmationDialogRef.current?.close()} disabled={isConfirming}>
                Keep as is
              </Button>
              <Button
                type="button"
                variant={confirmation.kind === "cancel" || confirmation.kind === "delete" ? "destructive" : "default"}
                className="w-full sm:w-auto"
                onClick={() => void confirmRequestAction()}
                disabled={isConfirming || (confirmation.kind === "pickup" && !pickupUnit) || (confirmation.kind === "cancel" && cancelReason.trim().length < 3)}
              >
                {isConfirming ? (
                  <>
                    <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" />
                    Saving...
                  </>
                ) : confirmation.kind === "pickup" ? "Confirm pickup"
                  : confirmation.kind === "return" ? "Confirm item returned"
                    : confirmation.kind === "cancel" ? "Cancel reservation"
                      : confirmation.kind === "clearance" ? "Confirm and complete"
                        : "Delete from my history"}
              </Button>
            </div>
          </div>
        ) : null}
      </dialog>
    </main>
  )
}

function InfoCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg bg-muted/60 px-3 py-2 @sm:block @sm:space-y-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium text-foreground">{value}</dd>
    </div>
  )
}

function SummaryCell({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn("rounded-lg bg-muted/60 px-3 py-2", wide && "sm:col-span-2")}>
      <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-xs font-medium text-foreground">{value}</dd>
    </div>
  )
}

function ReturnInspectionForm({
  pending,
  onSubmit,
}: {
  pending: boolean
  onSubmit: (inspection: ReturnInspectionInput) => Promise<boolean | void>
}) {
  const [condition, setCondition] = useState<ReturnCondition>("Good")
  const [componentsComplete, setComponentsComplete] = useState(true)
  const [missingComponents, setMissingComponents] = useState("")
  const [damageDescription, setDamageDescription] = useState("")
  const [notes, setNotes] = useState("")
  const [rentable, setRentable] = useState(true)
  const [cleaningRequired, setCleaningRequired] = useState(false)
  const [error, setError] = useState("")

  const damagedOrIncomplete = condition === "Damaged" || condition === "Incomplete" || !componentsComplete
  const effectiveCleaning = !damagedOrIncomplete && cleaningRequired
  const effectiveRentable = damagedOrIncomplete || effectiveCleaning ? false : rentable

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    if (!componentsComplete && missingComponents.trim().length < 2) {
      setError("List the missing components.")
      return
    }
    if (condition === "Incomplete" && componentsComplete) {
      setError("Uncheck complete components when the condition is Incomplete.")
      return
    }
    if (condition === "Damaged" && damageDescription.trim().length < 2) {
      setError("Describe the damage found on the item.")
      return
    }
    setError("")
    await onSubmit({
      condition,
      componentsComplete,
      missingComponents: missingComponents.trim(),
      damageDescription: damageDescription.trim(),
      notes: notes.trim(),
      rentable: effectiveRentable,
      cleaningRequired: effectiveCleaning,
    })
  }

  return (
    <form onSubmit={submit} className="@container mt-3 flex max-w-full min-w-0 flex-col gap-3 rounded-xl bg-card p-3" noValidate>
      <h3 className="text-xs font-semibold text-foreground">Return inspection form</h3>
      <div className="grid min-w-0 grid-cols-1 gap-3 @sm:grid-cols-2">
        <label className="grid min-w-0 max-w-full gap-1 text-[11px] font-medium text-muted-foreground">
          Item condition
          <select
            value={condition}
            onChange={(event) => setCondition(event.target.value as ReturnCondition)}
            className="h-9 w-full min-w-0 max-w-full truncate rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          >
            {RETURN_CONDITIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label} — {option.description}</option>
            ))}
          </select>
        </label>
        <div className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground">
          Components
          <label className="flex min-h-9 min-w-0 max-w-full items-center gap-2 rounded-lg border border-input bg-background px-2 text-xs font-normal text-foreground">
            <input
              type="checkbox"
              checked={componentsComplete}
              onChange={(event) => setComponentsComplete(event.target.checked)}
              className="size-3.5 shrink-0 accent-primary"
            />
            <span className="min-w-0 break-words">All components were returned</span>
          </label>
        </div>
      </div>

      {!componentsComplete ? (
        <label className="grid gap-1 text-[11px] font-medium text-muted-foreground">
          Missing components
          <input
            value={missingComponents}
            onChange={(event) => setMissingComponents(event.target.value)}
            maxLength={500}
            placeholder="For example, missing belt and garment bag"
            className="h-9 w-full min-w-0 max-w-full rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </label>
      ) : null}

      <label className="grid gap-1 text-[11px] font-medium text-muted-foreground">
        Damage description{condition === "Damaged" ? " (required)" : " (if applicable)"}
        <textarea
          rows={2}
          maxLength={1_000}
          value={damageDescription}
          onChange={(event) => setDamageDescription(event.target.value)}
          placeholder="Describe any stains, tears, or missing pieces."
          className="w-full min-w-0 max-w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-xs leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
        />
      </label>

      <label className="grid gap-1 text-[11px] font-medium text-muted-foreground">
        Additional notes
        <textarea
          rows={2}
          maxLength={1_000}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Anything the renter or future you should know."
          className="w-full min-w-0 max-w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-xs leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
        />
      </label>

      <label className="flex items-start gap-2 rounded-lg border border-border px-3 py-2 text-xs font-medium">
        <input type="checkbox" checked={effectiveCleaning} disabled={damagedOrIncomplete} onChange={e => setCleaningRequired(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
        <span>Cleaning is needed before renting again<span className="block text-xs font-normal text-muted-foreground">The rental can finish, but the dress stays unavailable until cleaning is confirmed.</span></span>
      </label>
      <label className="flex items-start gap-2 rounded-lg bg-secondary/60 px-3 py-2 text-[11px] font-medium text-foreground">
        <input
          type="checkbox"
          checked={effectiveRentable}
          disabled={damagedOrIncomplete || effectiveCleaning}
          onChange={(event) => setRentable(event.target.checked)}
          className="mt-0.5 size-3.5 accent-primary"
        />
        <span>
          This item is fit to be rented again
          {damagedOrIncomplete ? (
            <span className="mt-0.5 block text-[10px] font-normal text-muted-foreground">
              Damaged or incomplete items stay unavailable until they are repaired or completed.
            </span>
          ) : null}
        </span>
      </label>

      {error ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p> : null}

      <Button type="submit" size="sm" disabled={pending} aria-busy={pending}>
        {pending ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
        {pending ? "Submitting inspection..." : "Submit return inspection"}
      </Button>
    </form>
  )
}

function MessageComposer({
  requestId,
  onSend,
}: {
  requestId: string
  onSend: (text: string) => Promise<boolean>
}) {
  const [text, setText] = useState("")
  const [isSending, setIsSending] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = text.trim()
    if (!message || isSending) return
    setIsSending(true)
    try {
      if (await onSend(message)) setText("")
    } finally {
      setIsSending(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 flex gap-2">
      <label htmlFor={`owner-message-${requestId}`} className="sr-only">Message</label>
      <input
        id={`owner-message-${requestId}`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
            event.preventDefault()
          }
        }}
        placeholder="Write a message..."
        className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      />
      <Button type="submit" variant="outline" disabled={!text.trim() || isSending} aria-busy={isSending}>
        {isSending ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
        {isSending ? "Sending..." : "Send"}
      </Button>
    </form>
  )
}
