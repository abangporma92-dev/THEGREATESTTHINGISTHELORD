"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Circle, LoaderCircle, MapPin, Store, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { StatusBadge } from "./ui"
import { RentalReviewForm } from "./rental-review-form"
import { formatDateRange, type Item, type RentalRequest, type RentalStatus } from "@/lib/abang"
import {
  RENTER_STATUS_DESCRIPTION,
  RENTER_TIMELINE_STEPS,
  RETURN_CONDITION_LABELS,
  canRenterCancel,
  formatManilaDate,
  formatManilaDateTime,
  getTimelineStepState,
  isMessagingOpen,
} from "@/lib/rental-lifecycle"

type ReviewSubmitResult = { success: true } | { success: false; error: string }

const STATUS_TONE: Record<RentalStatus, { banner: string; text: string }> = {
  "Pending Approval": { banner: "bg-amber-500/10", text: "text-amber-700" },
  Approved: { banner: "bg-emerald-500/10", text: "text-emerald-700" },
  "Ready for Pickup": { banner: "bg-teal-500/10", text: "text-teal-700" },
  Ongoing: { banner: "bg-sky-500/10", text: "text-sky-700" },
  Overdue: { banner: "bg-rose-500/10", text: "text-rose-700" },
  Returned: { banner: "bg-sky-500/10", text: "text-sky-700" },
  Clearance: { banner: "bg-indigo-500/10", text: "text-indigo-700" },
  Completed: { banner: "bg-emerald-500/10", text: "text-emerald-700" },
  Declined: { banner: "bg-destructive/10", text: "text-destructive" },
  Cancelled: { banner: "bg-muted", text: "text-muted-foreground" },
}

export function StatusScreen({
  request,
  item,
  justSubmitted,
  onBackToItems,
  onSendMessage,
  onSubmitReview,
  onCancel,
}: {
  request: RentalRequest | null
  item?: Item
  justSubmitted: boolean
  onBackToItems: () => void
  onSendMessage: (text: string) => Promise<boolean>
  onSubmitReview: (requestId: string, rating: number, comment: string) => Promise<ReviewSubmitResult>
  onCancel: (requestId: string, reason: string) => Promise<boolean>
}) {
  const [showCancel, setShowCancel] = useState(false)
  const [cancelReason, setCancelReason] = useState("")
  const [isCancelling, setIsCancelling] = useState(false)
  const cancelDialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = cancelDialogRef.current
    if (!dialog) return
    if (showCancel && !dialog.open) dialog.showModal()
    if (!showCancel && dialog.open) dialog.close()
  }, [showCancel])

  if (!request) {
    return (
      <main className="mx-auto w-full max-w-2xl px-3 py-5 sm:px-6 sm:py-8">
        <div className="rounded-2xl border border-dashed border-border bg-card p-10 text-center">
          <p className="text-sm font-medium text-foreground">No active rental request</p>
          <p className="mt-1 text-sm text-muted-foreground">Submit a rental request to track its status here.</p>
          <Button className="mt-4" onClick={onBackToItems}>
            Browse items
          </Button>
        </div>
      </main>
    )
  }

  const tone = STATUS_TONE[request.status]
  const wasOverdue = request.status === "Overdue" || request.history.some((event) => event.toStatus === "Overdue")
  const timelineSteps = RENTER_TIMELINE_STEPS.filter((step) => step.status !== "Overdue" || wasOverdue)
  const canMessage = isMessagingOpen(request.status)
  const canCancel = canRenterCancel(request.status)
  const inspectionRecorded = request.returnCondition !== null || request.inspectedAt !== null

  async function confirmCancel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!request || isCancelling) return
    const reason = cancelReason.trim()
    if (reason.length < 3) return
    setIsCancelling(true)
    try {
      if (await onCancel(request.id, reason)) {
        setShowCancel(false)
        setCancelReason("")
        cancelDialogRef.current?.close()
      }
    } finally {
      setIsCancelling(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-2xl px-3 py-5 sm:px-6 sm:py-8">
      <h1 className="text-2xl font-bold text-foreground">Dress rental status</h1>
      <p className="mt-1 text-sm text-muted-foreground">Track every stage of your rental.</p>

      {justSubmitted ? (
        <p role="status" className="mt-4 flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700">
          <Check aria-hidden="true" className="size-4" />
          Rental request submitted successfully.
        </p>
      ) : null}

      <div className="mt-6 overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className={cn("px-4 py-6 text-center sm:px-6 sm:py-8", tone.banner)}>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Current status</p>
          <p className={cn("mt-2 break-words text-2xl font-extrabold tracking-tight sm:text-4xl", tone.text)}>
            {request.status.toUpperCase()}
          </p>
          <div className="mt-3 flex justify-center">
            <StatusBadge status={request.status} />
          </div>
          <p className="mx-auto mt-3 max-w-md text-xs leading-relaxed text-muted-foreground sm:text-sm">
            {RENTER_STATUS_DESCRIPTION[request.status]}
          </p>
        </div>

        <div className="flex gap-3 border-t border-border p-4">
          <div className="size-20 shrink-0 overflow-hidden rounded-xl bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={item?.image || "/items/champagne-satin-midi.png"}
              alt={item?.name || request.itemName}
              className="size-full object-cover object-top"
            />
          </div>
          <div className="min-w-0">
            <h2 className="break-words font-semibold text-foreground">{request.itemName}</h2>
            <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
              <Store aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="break-words">{request.store}</span>
            </p>
            {item ? (
              <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                <MapPin aria-hidden="true" className="size-3 shrink-0" />
                {item.storeLocation}
              </p>
            ) : null}
          </div>
        </div>

        <dl className="divide-y divide-border border-t border-border">
          <DetailRow label="Rental start date" value={formatManilaDate(request.startDate)} />
          <DetailRow label="Agreed return date" value={formatManilaDate(request.endDate)} />
          <DetailRow
            label="Return deadline"
            value={`${formatManilaDate(request.returnDeadline)} · 11:59 PM Manila`}
          />
          {request.approvedAt ? <DetailRow label="Approved on" value={formatManilaDateTime(request.approvedAt)} /> : null}
          {request.readyForPickupAt ? <DetailRow label="Ready for pickup" value={formatManilaDateTime(request.readyForPickupAt)} /> : null}
          {request.pickedUpAt ? <DetailRow label="Actual pickup date" value={formatManilaDateTime(request.pickedUpAt)} /> : null}
          {request.returnedAt ? <DetailRow label={request.returnedEarly ? "Actual return date (early)" : "Actual return date"} value={formatManilaDateTime(request.returnedAt)} /> : null}
          {request.clearedAt ? <DetailRow label="Clearance confirmed" value={formatManilaDateTime(request.clearedAt)} /> : null}
          {request.completedAt ? <DetailRow label="Completed on" value={formatManilaDateTime(request.completedAt)} /> : null}
        </dl>
      </div>

      {request.status === "Cancelled" ? (
        <section className="mt-4 rounded-xl border border-border bg-muted/60 px-4 py-3">
          <h2 className="text-sm font-semibold text-foreground">Reservation cancelled</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Cancelled by {request.cancelledByRole === "renter" ? "you" : "the shop"}
            {request.cancelledAt ? ` on ${formatManilaDateTime(request.cancelledAt)}` : ""}. No pickup will follow and the reserved units were released.
          </p>
          {request.cancellationReason ? (
            <p className="mt-2 rounded-lg bg-card px-3 py-2 text-xs text-foreground">
              <span className="font-semibold">Reason:</span> {request.cancellationReason}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="mt-6 rounded-2xl border border-border bg-card p-4 shadow-sm" aria-labelledby="rental-progress-title">
        <h2 id="rental-progress-title" className="text-sm font-semibold text-card-foreground">Rental progress</h2>
        {request.status === "Declined" ? (
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            The shop declined this request, so the rental did not proceed to pickup.
          </p>
        ) : (
          <ol className="mt-3 flex flex-col gap-0">
            {timelineSteps.map((step, index) => {
              const state = request.status === "Cancelled"
                ? "upcoming"
                : getTimelineStepState(step.status, request.status)
              return (
                <li key={step.status} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <span
                      className={cn(
                        "grid size-5 shrink-0 place-items-center rounded-full border text-[10px]",
                        state === "done" && "border-primary bg-primary text-primary-foreground",
                        state === "current" && "border-primary bg-primary/10 text-primary",
                        state === "upcoming" && "border-border bg-background text-muted-foreground",
                      )}
                    >
                      {state === "done" ? <Check aria-hidden="true" className="size-3" /> : <Circle aria-hidden="true" className="size-2 fill-current" />}
                    </span>
                    {index < timelineSteps.length - 1 ? (
                      <span className={cn("my-0.5 w-px flex-1", state === "done" ? "bg-primary" : "bg-border")} aria-hidden="true" />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1 pb-3">
                    <p
                      className={cn(
                        "text-xs font-semibold",
                        state === "upcoming" ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {step.label}
                      {state === "current" ? <span className="ml-2 text-[10px] font-medium text-primary">Current</span> : null}
                    </p>
                    <p className="text-[10px] text-muted-foreground">{timelineHint(step.status, request)}</p>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </section>

      {request.status === "Returned" ? (
        <section className="mt-4 rounded-xl border border-sky-500/20 bg-sky-500/5 px-4 py-3">
          <h2 className="text-sm font-semibold text-foreground">Return recorded · awaiting inspection</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            The shop recorded the item as returned {request.returnedAt ? formatManilaDateTime(request.returnedAt) : ""}.{request.returnedEarly ? ` It came back early; the agreed rental period (${formatManilaDate(request.startDate)}–${formatManilaDate(request.endDate)}) is preserved in this transaction.` : ""} They will inspect its condition before clearing the rental.
          </p>
        </section>
      ) : null}

      {inspectionRecorded ? (
        <section className="mt-4 rounded-2xl border border-border bg-card p-4 shadow-sm" aria-labelledby="return-inspection-title">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="return-inspection-title" className="text-sm font-semibold text-card-foreground">Return inspection</h2>
            {request.status === "Clearance" ? (
              <span className="rounded-full bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold text-indigo-700">Awaiting clearance</span>
            ) : request.clearedAt ? (
              <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-700">Cleared</span>
            ) : null}
          </div>
          <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
            <InspectionItem label="Item condition" value={request.returnCondition ? RETURN_CONDITION_LABELS[request.returnCondition] : "—"} />
            <InspectionItem label="Components" value={request.componentsComplete === null ? "—" : request.componentsComplete ? "Complete" : "Missing components"} />
            {request.missingComponents ? <InspectionItem label="Missing components" value={request.missingComponents} /> : null}
            <InspectionItem label="Fit to rent again" value={request.rentableAfterInspection === null ? "Pending" : request.cleaningRequired ? "Cleaning required" : request.rentableAfterInspection ? "Yes" : "No — not rentable yet"} />
            {request.inspectedAt ? <InspectionItem label="Inspected on" value={formatManilaDateTime(request.inspectedAt)} /> : null}
            {request.damageDescription ? <InspectionItem label="Damage description" value={request.damageDescription} wide /> : null}
            {request.inspectionNotes ? <InspectionItem label="Shop notes" value={request.inspectionNotes} wide /> : null}
          </dl>
          <p className="mt-3 rounded-lg bg-muted/60 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            {request.status === "Clearance"
              ? "Your return is being reviewed before the transaction is completed."
              : request.status === "Completed"
                ? "The shop confirmed clearance and closed this rental."
                : "Inspection details will appear here after the shop reviews the returned item."}
          </p>
        </section>
      ) : null}

      {request.status === "Completed" ? (
        <section className="mt-4 rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
          <h2 className="text-sm font-semibold text-foreground">Rental completed</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Your completed rental is saved in your history.
          </p>
          {request.itemReviewSubmitted ? (
            <p role="status" className="mt-3 text-xs font-medium text-primary">Your item review has been submitted.</p>
          ) : (
            <RentalReviewForm
              requestId={request.id}
              title="Review this dress"
              description="Share a helpful, honest note for the next renter."
              commentLabel="Note for future renters (optional)"
              submitLabel="Submit item review"
              onSubmit={(rating, comment) => onSubmitReview(request.id, rating, comment)}
            />
          )}
        </section>
      ) : null}

      {canCancel ? (
        <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-card-foreground">Need to cancel?</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              You can cancel before pickup. The reserved units will be released.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setShowCancel(true)}>
            Cancel reservation
          </Button>
        </section>
      ) : null}

      <section className="mt-6 rounded-2xl border border-border bg-card p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-card-foreground">Message the store owner</h2>
        <div className="mt-3 space-y-2">
          {request.messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ask about pickup, item details, or your rental dates.</p>
          ) : request.messages.map((message) => (
            <div key={message.id} className={`min-w-0 rounded-lg px-3 py-2 text-sm ${message.sender === "renter" ? "mr-6 bg-primary/10" : "ml-6 bg-muted"}`}>
              <p className="break-words font-medium text-foreground">{message.senderName}</p>
              <p className="break-words text-foreground">{message.text}</p>
            </div>
          ))}
        </div>
        {canMessage ? <MessageComposer onSend={onSendMessage} /> : (
          <p className="mt-3 text-xs text-muted-foreground">Messaging is closed for this rental.</p>
        )}
      </section>

      <div className="mt-6 flex justify-center">
        <Button variant="outline" onClick={onBackToItems}>
          {justSubmitted ? "Browse more items" : "Back to rentals"}
        </Button>
      </div>

      <dialog
        ref={cancelDialogRef}
        aria-labelledby="cancel-reservation-title"
        aria-describedby="cancel-reservation-description"
        onCancel={() => setShowCancel(false)}
        onClose={() => setShowCancel(false)}
        className="m-auto w-[min(26rem,calc(100vw-24px))] rounded-2xl border border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/55"
      >
        {showCancel ? (
          <form onSubmit={confirmCancel} className="p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Before pickup</p>
                <h2 id="cancel-reservation-title" className="mt-1 text-lg font-semibold tracking-tight">Cancel this reservation?</h2>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label="Close cancellation dialog" onClick={() => setShowCancel(false)}>
                <X />
              </Button>
            </div>
            <p id="cancel-reservation-description" className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {request.itemName} will be released back to {request.store}. Tell the shop why you are cancelling.
            </p>
            <label htmlFor="cancel-reason" className="mt-4 block text-xs font-medium text-foreground">
              Cancellation reason
              <textarea
                id="cancel-reason"
                required
                minLength={3}
                maxLength={500}
                rows={3}
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder="For example, my event date changed."
                className="mt-1.5 w-full resize-y rounded-xl border border-input bg-background px-3 py-2 text-sm leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
              />
            </label>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setShowCancel(false)} disabled={isCancelling}>
                Keep reservation
              </Button>
              <Button type="submit" variant="destructive" className="w-full sm:w-auto" disabled={isCancelling || cancelReason.trim().length < 3} aria-busy={isCancelling}>
                {isCancelling ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
                {isCancelling ? "Cancelling..." : "Cancel reservation"}
              </Button>
            </div>
          </form>
        ) : null}
      </dialog>
    </main>
  )
}

function timelineHint(status: RentalStatus, request: RentalRequest) {
  switch (status) {
    case "Pending Approval":
      return "Request sent to the shop owner."
    case "Approved":
      return request.approvedAt ? `Approved ${formatManilaDateTime(request.approvedAt)}. Pickup not yet completed.` : "Reservation confirmed; item not yet collected."
    case "Ready for Pickup":
      return request.readyForPickupAt ? `Prepared ${formatManilaDateTime(request.readyForPickupAt)}.` : "Item prepared for collection."
    case "Ongoing":
      return request.pickedUpAt ? `Collected ${formatManilaDateTime(request.pickedUpAt)}.` : "Item physically collected."
    case "Overdue":
      return `Return deadline passed (${formatManilaDate(request.returnDeadline)}).`
    case "Returned":
      return request.returnedAt ? `Recorded ${formatManilaDateTime(request.returnedAt)}.` : "Item physically returned."
    case "Clearance":
      return "Return inspection completed; waiting for clearance confirmation."
    case "Completed":
      return request.completedAt ? `Completed ${formatManilaDateTime(request.completedAt)}.` : "Rental closed."
    default:
      return ""
  }
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium text-foreground">{value}</dd>
    </div>
  )
}

function InspectionItem({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn("rounded-lg bg-muted/60 px-3 py-2", wide && "sm:col-span-2")}>
      <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-xs font-medium text-foreground">{value}</dd>
    </div>
  )
}

function MessageComposer({ onSend }: { onSend: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("")
  const [isSending, setIsSending] = useState(false)

  async function submit(event: React.FormEvent) {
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
      <label htmlFor="message" className="sr-only">Message</label>
      <input
        id="message"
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
