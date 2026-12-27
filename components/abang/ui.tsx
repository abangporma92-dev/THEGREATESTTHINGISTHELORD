import { cn } from "@/lib/utils"
import type { Availability, RentalStatus } from "@/lib/abang"

export function LotusMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 56 42"
      fill="none"
      className={cn("size-8", className)}
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M28 33c-6-7-7-16 0-26 7 10 6 19 0 26Z" />
      <path d="M27 33c-9-1-16-5-21-12 9-1 17 3 21 12Z" />
      <path d="M29 33c9-1 16-5 21-12-9-1-17 3-21 12Z" />
      <path d="M16 36c5-3 19-3 24 0" />
      <path d="M9 31c2 4 5 6 9 7m29-7c-2 4-5 6-9 7" />
      <path d="M20 13c-2-3-5-4-8-3 1 4 4 7 8 8m16-5c2-3 5-4 8-3-1 4-4 7-8 8" />
    </svg>
  )
}

export function PormaMark({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative inline-block size-8 shrink-0 overflow-hidden", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/porma-logo.png"
        alt=""
        className="absolute left-1/2 top-[-37.5%] w-[280%] max-w-none -translate-x-1/2 select-none"
      />
    </span>
  )
}

export function PormaWordmark({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="Pormá formal wear rental"
      className={cn("inline-flex w-fit shrink-0 items-center gap-2 whitespace-nowrap leading-none", className)}
    >
      <PormaMark className="size-9" />
      <span className="text-xl font-semibold tracking-tight text-primary">Pormá</span>
    </span>
  )
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap", className)}>
      <PormaMark className="size-8" />
      <span className="text-lg font-semibold leading-none tracking-tight text-foreground">Pormá</span>
    </span>
  )
}

const statusStyles: Record<string, string> = {
  Available: "bg-primary/10 text-primary ring-primary/20",
  "Pending Approval": "bg-amber-500/10 text-amber-700 ring-amber-500/20",
  Approved: "bg-emerald-500/10 text-emerald-700 ring-emerald-600/20",
  "Ready for Pickup": "bg-teal-500/10 text-teal-700 ring-teal-600/20",
  Ongoing: "bg-sky-500/10 text-sky-700 ring-sky-600/20",
  Overdue: "bg-rose-500/10 text-rose-700 ring-rose-600/20",
  Returned: "bg-sky-500/10 text-sky-700 ring-sky-600/20",
  Clearance: "bg-indigo-500/10 text-indigo-700 ring-indigo-600/20",
  Completed: "bg-primary/10 text-primary ring-primary/20",
  Declined: "bg-destructive/10 text-destructive ring-destructive/20",
  Cancelled: "bg-muted text-muted-foreground ring-border",
  Unavailable: "bg-muted text-muted-foreground ring-border",
}

export function StatusBadge({
  status,
  className,
}: {
  status: Availability | RentalStatus
  className?: string
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset",
        statusStyles[status] ?? statusStyles.Unavailable,
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {status}
    </span>
  )
}
