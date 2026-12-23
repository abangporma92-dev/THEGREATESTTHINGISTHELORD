"use client"

import { useMemo, useState } from "react"
import { ArrowRight, Package, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { StatusBadge } from "./ui"
import { cn } from "@/lib/utils"
import { formatDateRange, formatPrice, type Item, type RentalRequest, type RentalStatus } from "@/lib/abang"

const statusFilters: Array<{ label: string; value: RentalStatus | "All" }> = [
  { label: "All", value: "All" },
  { label: "Pending", value: "Pending Approval" },
  { label: "Approved", value: "Approved" },
  { label: "Ready", value: "Ready for Pickup" },
  { label: "Ongoing", value: "Ongoing" },
  { label: "Overdue", value: "Overdue" },
  { label: "Returned", value: "Returned" },
  { label: "Clearance", value: "Clearance" },
  { label: "Completed", value: "Completed" },
  { label: "Declined", value: "Declined" },
  { label: "Cancelled", value: "Cancelled" },
]

export function RentalsScreen({
  requests,
  items,
  onSelectRequest,
  onBrowseItems,
}: {
  requests: RentalRequest[]
  items: Item[]
  onSelectRequest: (request: RentalRequest) => void
  onBrowseItems: () => void
}) {
  const [query, setQuery] = useState("")
  const [status, setStatus] = useState<RentalStatus | "All">("All")
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])

  const filteredRequests = useMemo(() => {
    const search = query.trim().toLowerCase()
    return requests.filter((request) => {
      const matchesSearch =
        !search ||
        request.itemName.toLowerCase().includes(search) ||
        request.store.toLowerCase().includes(search)
      const matchesStatus = status === "All" || request.status === status
      return matchesSearch && matchesStatus
    })
  }, [query, requests, status])

  return (
    <main className="flex min-h-full flex-col gap-4 px-4 pb-5 pt-3">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">Your activity</p>
          <h1 className="mt-1 text-[22px] font-semibold leading-tight tracking-tight text-foreground">Rented dresses</h1>
        </div>
        <span className="rounded-full bg-muted px-3 py-1.5 text-[11px] font-semibold text-foreground">
          {requests.length} {requests.length === 1 ? "rental" : "rentals"}
        </span>
      </header>

      <label className="relative block">
        <span className="sr-only">Search rented dresses</span>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search your rental history..."
          className="h-10 w-full rounded-full border border-input bg-card pl-9 pr-4 text-xs outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
        />
      </label>

      <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Filter rentals by status">
        {statusFilters.map((filter) => (
          <button
            key={filter.value}
            type="button"
            onClick={() => setStatus(filter.value)}
            aria-pressed={status === filter.value}
            className={cn(
              "shrink-0 rounded-full border px-3 py-1.5 text-[10px] font-semibold transition-colors",
              status === filter.value
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {filteredRequests.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card px-6 py-10 text-center">
          <div className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
            <Package aria-hidden="true" className="size-5" />
          </div>
          <h2 className="mt-4 text-sm font-semibold text-foreground">
            {requests.length === 0 ? "No rentals yet" : "No matching rentals"}
          </h2>
          <p className="mt-1 max-w-[220px] text-xs leading-relaxed text-muted-foreground">
            {requests.length === 0
              ? "Your dress requests and their approval status will show up here."
              : "Try another search or status filter."}
          </p>
          {requests.length === 0 ? (
            <Button type="button" size="sm" className="mt-5" onClick={onBrowseItems}>
              Browse dresses <ArrowRight data-icon="inline-end" />
            </Button>
          ) : null}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {filteredRequests.map((request) => {
            const item = itemById.get(request.itemId)
            return (
              <li key={request.id}>
                <button
                  type="button"
                  onClick={() => onSelectRequest(request)}
                  className="group flex w-full gap-3 rounded-2xl border border-border bg-card p-2.5 text-left shadow-[0_4px_14px_rgba(15,23,42,0.04)] transition hover:border-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <div className="size-[86px] shrink-0 overflow-hidden rounded-xl bg-muted">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item?.image || "/items/champagne-satin-midi.png"}
                      alt={item?.name || request.itemName}
                      className="size-full object-cover"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-semibold text-foreground">{request.itemName}</p>
                        <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{request.store}</p>
                      </div>
                      <StatusBadge status={request.status} className="shrink-0 px-2 py-0.5 text-[9px]" />
                    </div>
                    <div className="flex items-end justify-between gap-2">
                      <div>
                        <p className="text-[10px] text-muted-foreground">{formatDateRange(request.startDate, request.endDate)}</p>
                        {item ? <p className="mt-0.5 text-[10px] font-medium text-foreground">{formatPrice(item.pricePerDay)} <span className="font-normal text-muted-foreground">/ day</span></p> : null}

                      </div>
                      <ArrowRight aria-hidden="true" className="mb-0.5 size-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-foreground" />
                    </div>
                  </div>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
