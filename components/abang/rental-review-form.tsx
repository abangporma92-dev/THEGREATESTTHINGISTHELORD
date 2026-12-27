"use client"

import { useState } from "react"
import { Star } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type ReviewActionResult = { success: true } | { success: false; error: string }

export function RentalReviewForm({
  requestId,
  title,
  description,
  commentLabel,
  commentPlaceholder = "Share a helpful detail about your experience.",
  submitLabel,
  onSubmit,
}: {
  requestId: string
  title: string
  description: string
  commentLabel: string
  commentPlaceholder?: string
  submitLabel: string
  onSubmit: (rating: number, comment: string) => Promise<ReviewActionResult>
}) {
  const [rating, setRating] = useState(0)
  const [comment, setComment] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState("")

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!rating) {
      setError("Choose a star rating before submitting.")
      return
    }

    setIsSubmitting(true)
    setError("")
    try {
      const result = await onSubmit(rating, comment.trim())
      if (!result.success) setError(result.error)
    } catch {
      setError("We couldn't save your review. Please try again.")
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 rounded-xl border border-border bg-background p-3">
      <div>
        <h3 className="text-xs font-semibold text-foreground">{title}</h3>
        <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">{description}</p>
      </div>

      <fieldset className="mt-3">
        <legend className="text-[11px] font-medium text-foreground">Your rating</legend>
        <div className="mt-1 flex gap-1">
          {Array.from({ length: 5 }, (_, index) => {
            const value = index + 1
            return (
              <label
                key={value}
                className="relative inline-flex size-9 shrink-0 cursor-pointer items-center justify-center"
              >
                <input
                  type="radio"
                  name={`rating-${requestId}`}
                  value={value}
                  checked={rating === value}
                  onChange={() => {
                    setRating(value)
                    if (error) setError("")
                  }}
                  aria-label={`${value} out of 5 stars`}
                  className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0"
                />
                <span
                  className={cn(
                    "pointer-events-none grid size-full place-items-center rounded-lg transition peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
                    rating >= value ? "text-amber-500" : "text-muted-foreground hover:text-amber-500",
                  )}
                >
                  <Star aria-hidden="true" className={cn("size-5", rating >= value && "fill-current")} />
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>

      <label htmlFor={`review-comment-${requestId}`} className="mt-3 block text-[11px] font-medium text-foreground">
        {commentLabel}
      </label>
      <textarea
        id={`review-comment-${requestId}`}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        maxLength={1_000}
        rows={3}
        placeholder={commentPlaceholder}
        className="mt-1 w-full resize-y rounded-lg border border-input bg-card px-3 py-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      />
      <p className="mt-1 text-right text-[9px] text-muted-foreground">{comment.length}/1,000</p>

      {error ? <p role="alert" className="mt-2 text-xs text-destructive">{error}</p> : null}
      <Button type="submit" size="sm" className="mt-2 w-full" disabled={isSubmitting}>
        {isSubmitting ? "Saving review…" : submitLabel}
      </Button>
    </form>
  )
}
