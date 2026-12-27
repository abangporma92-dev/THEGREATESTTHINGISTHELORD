"use client"

import { useState } from "react"
import { ArrowLeft, LoaderCircle, MapPin, Star } from "lucide-react"
import { Button } from "@/components/ui/button"
import { StatusBadge } from "./ui"
import { formatDateRange, formatPrice, getItemAvailability, rentalDays, type Item } from "@/lib/abang"

export function DetailsScreen({
  item,
  onBack,
  onSubmit,
  submitting = false,
  submitError = "",
}: {
  item: Item
  onBack: () => void
  onSubmit: (startDate: string, endDate: string) => void | Promise<void>
  submitting?: boolean
  submitError?: string
}) {
  const [startDate, setStartDate] = useState(() => getLocalDate(0))
  const [endDate, setEndDate] = useState(() => getLocalDate(1))
  const [error, setError] = useState("")
  const [showAllReviews, setShowAllReviews] = useState(false)

  const reviewCount = item.reviews.length
  const averageRating = reviewCount
    ? item.reviews.reduce((total, review) => total + review.rating, 0) / reviewCount
    : 0
  const visibleReviews = showAllReviews ? item.reviews : item.reviews.slice(0, 3)
  const available = getItemAvailability(item) === "Available"
  const validRange =
    !!startDate && !!endDate && new Date(endDate) >= new Date(startDate)
  const days = validRange ? rentalDays(startDate, endDate) : 0
  const total = days * item.pricePerDay

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!available) {
      setError("This dress is currently unavailable for rent.")
      return
    }
    if (!startDate || !endDate) {
      setError("Please select both a start and end date.")
      return
    }
    if (new Date(endDate) < new Date(startDate)) {
      setError("The end date must be on or after the start date.")
      return
    }
    setError("")
    onSubmit(startDate, endDate)
  }

  return (
    <main className="mx-auto flex min-h-full w-full max-w-md flex-col gap-3 px-4 pb-6 pt-2">
      <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2 w-fit rounded-full text-foreground">
        <ArrowLeft data-icon="inline-start" aria-hidden="true" />
        Back to dresses
      </Button>

      <div className="flex flex-col gap-4">
        <article className="overflow-hidden rounded-[26px] border border-border bg-card shadow-sm">
          <div className="relative aspect-[.9] w-full bg-secondary">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={item.image}
              alt={`${item.name} available to rent from ${item.store}`}
              className="size-full object-cover object-top"
            />
            <div className="absolute left-3 top-3">
              <StatusBadge status={getItemAvailability(item)} className="border border-white/70 bg-card/95 px-3 py-1.5 text-[10px] shadow-sm" />
            </div>
          </div>

          <div className="flex flex-col gap-4 p-4">
            <section aria-labelledby="dress-title">
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">{item.category} edit</p>
              <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h1 id="dress-title" className="min-w-0 text-[22px] font-semibold leading-tight tracking-tight text-foreground">{item.name}</h1>
                <p className="shrink-0 text-sm font-semibold text-primary">{formatPrice(item.pricePerDay)} <span className="font-normal text-muted-foreground">/ day</span></p>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                <p className="min-w-0 break-words text-muted-foreground">{item.store} · {item.storeOwner}</p>
                <p className="flex shrink-0 items-center gap-1 font-semibold text-foreground" aria-label={reviewCount ? `${averageRating.toFixed(1)} out of 5 stars, ${reviewCount} renter reviews` : "No renter ratings yet"}>
                  {reviewCount ? <Star aria-hidden="true" className="size-3 fill-amber-500 text-amber-500" /> : null}
                  {reviewCount ? averageRating.toFixed(1) : "New"} <span className="font-normal text-muted-foreground">({reviewCount})</span>
                </p>
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">{item.inventoryCount} {item.inventoryCount === 1 ? "unit" : "units"} in stock</p>
              {item.stock ? (
                <div className="mt-2 rounded-xl bg-secondary/70 px-3 py-2">
                  <p className="text-[10px] font-semibold text-foreground">
                    {item.stock.availableNow} {item.stock.availableNow === 1 ? "unit" : "units"} available today
                  </p>
                  <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
                    {item.stock.rentedOut ? `${item.stock.rentedOut} rented out${item.stock.overdue ? ` (${item.stock.overdue} overdue)` : ""} · ` : ""}
                    {item.stock.inInspection ? `${item.stock.inInspection} in return inspection · ` : ""}
                    {item.stock.reservedUpcoming ? `${item.stock.reservedUpcoming} reserved for upcoming dates · ` : ""}
                    {item.stock.damaged ? `${item.stock.damaged} damaged/unrentable` : "Future dates are checked when you submit a request."}
                  </p>
                </div>
              ) : null}
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{item.description}</p>
            </section>

            <section aria-labelledby="store-title" className="rounded-2xl border border-border bg-secondary/70 p-3.5">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary" aria-hidden="true">
                  {item.storeOwner.split(" ").map((part) => part[0]).slice(0, 2).join("").toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <h2 id="store-title" className="truncate text-sm font-semibold text-foreground">{item.store}</h2>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">Run by {item.storeOwner}</p>
                  <p className="mt-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                    <MapPin aria-hidden="true" className="size-3 shrink-0" />
                    {item.storeLocation}
                  </p>
                </div>
              </div>
            </section>

            <section aria-labelledby="dress-reviews-title" className="rounded-2xl border border-border bg-card p-3.5 shadow-sm">
              <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="dress-reviews-title" className="text-sm font-semibold text-foreground">Renter reviews</h2>
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    {reviewCount === 0 ? "No ratings yet" : `${reviewCount} verified rental ${reviewCount === 1 ? "review" : "reviews"}`}
                  </p>
                </div>
                {reviewCount > 0 ? (
                  <div className="flex shrink-0 items-center gap-1 rounded-full bg-secondary px-2 py-1 text-xs font-semibold text-foreground" aria-label={`${averageRating.toFixed(1)} out of 5 stars`}>
                    <Star aria-hidden="true" className="size-3.5 fill-amber-500 text-amber-500" />
                    {averageRating.toFixed(1)}
                  </div>
                ) : null}
              </div>
              {visibleReviews.length > 0 ? (
                <ul className="mt-3 flex flex-col gap-2">
                  {visibleReviews.map((review) => (
                    <li key={review.id} className="min-w-0 rounded-xl bg-secondary/70 p-3">
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-[11px] font-semibold text-foreground">{review.reviewerName}</p>
                          <p className="mt-0.5 text-[9px] text-muted-foreground">{formatReviewDate(review.createdAt)}</p>
                        </div>
                        <ReviewStars rating={review.rating} />
                      </div>
                      <p className="mt-2 break-words text-[11px] leading-relaxed text-foreground">
                        {review.comment || "No written note was added."}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 rounded-xl bg-secondary/60 p-3 text-[11px] leading-relaxed text-muted-foreground">
                  Renters can leave a rating after the owner confirms a completed rental.
                </p>
              )}
              {reviewCount > 3 ? (
                <Button type="button" variant="ghost" size="sm" className="mt-2 w-full" onClick={() => setShowAllReviews((value) => !value)}>
                  {showAllReviews ? "Show fewer reviews" : `Show all ${reviewCount} reviews`}
                </Button>
              ) : null}
            </section>

            <form onSubmit={submit} className="rounded-2xl border border-border bg-card p-3.5 shadow-sm" noValidate>
              <h2 className="text-sm font-semibold text-card-foreground">Choose your rental dates</h2>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="start-date" className="text-[11px] font-medium text-card-foreground">Start date</label>
                  <input
                    id="start-date"
                    type="date"
                    min={getLocalDate(0)}
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="h-10 min-w-0 w-full rounded-lg border border-input bg-background px-2 text-[11px] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="end-date" className="text-[11px] font-medium text-card-foreground">End date</label>
                  <input
                    id="end-date"
                    type="date"
                    min={startDate || getLocalDate(0)}
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="h-10 min-w-0 w-full rounded-lg border border-input bg-background px-2 text-[11px] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                  />
                </div>
              </div>

              {validRange ? (
                <div className="mt-3 space-y-2">
                  <p className="text-[10px] text-muted-foreground">
                    {formatDateRange(startDate, endDate)} · {days} {days === 1 ? "day" : "days"}
                  </p>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-secondary px-3 py-2 text-xs">
                    <span className="text-muted-foreground">Estimated total</span>
                    <span className="font-semibold text-foreground">{formatPrice(total)}</span>
                  </div>
                </div>
              ) : null}

              {error || submitError ? (
                <p role="alert" className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error || submitError}
                </p>
              ) : null}

              <Button type="submit" size="lg" className="mt-3 w-full" disabled={!available || submitting} aria-busy={submitting}>
                {submitting ? <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" /> : null}
                {submitting ? "Submitting request..." : available ? "Request this dress" : "Unavailable"}
              </Button>
            </form>
          </div>
        </article>
      </div>
    </main>
  )
}

function ReviewStars({ rating }: { rating: number }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5" role="img" aria-label={`${rating} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, index) => (
        <Star
          key={index}
          aria-hidden="true"
          className={`size-3 ${index < rating ? "fill-amber-500 text-amber-500" : "text-muted-foreground/40"}`}
        />
      ))}
    </span>
  )
}

function formatReviewDate(value: string) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
  }).format(new Date(value))
}

function getLocalDate(daysFromToday: number): string {
  const date = new Date()
  date.setDate(date.getDate() + daysFromToday)
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 10)
}
