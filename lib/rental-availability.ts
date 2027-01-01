export type RentalPeriod = {
  startDate: string
  endDate: string
}

export type ItemCommitment = RentalPeriod & {
  status: string
}

function nextCalendarDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

export function addCalendarDays(date: string, days: number) {
  const result = new Date(`${date}T00:00:00.000Z`)
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

export function getManilaToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now)
  const value = (name: string) => parts.find((part) => part.type === name)?.value ?? ""
  return `${value("year")}-${value("month")}-${value("day")}`
}

export function maximumConcurrentRentals(periods: RentalPeriod[]) {
  const events = new Map<string, number>()

  for (const period of periods) {
    events.set(period.startDate, (events.get(period.startDate) ?? 0) + 1)
    const afterEnd = nextCalendarDate(period.endDate)
    events.set(afterEnd, (events.get(afterEnd) ?? 0) - 1)
  }

  let active = 0
  let maximum = 0
  for (const date of Array.from(events.keys()).sort()) {
    active += events.get(date) ?? 0
    maximum = Math.max(maximum, active)
  }

  return maximum
}

/**
 * Turns an item's rental history into the periods that occupy a physical unit.
 * Ongoing rentals block their agreed dates. Overdue rentals block until the requested
 * period ends because their real return date is unknown. Returned or in-clearance items
 * block through today because the unit is still inside the shop and not yet cleared.
 */
export function blockingPeriodsForItem(
  commitments: ReadonlyArray<ItemCommitment>,
  requestedEndDate: string,
  today: string,
): RentalPeriod[] {
  const periods: RentalPeriod[] = []
  for (const commitment of commitments) {
    if (commitment.status === "Pending Approval" || commitment.status === "Approved" || commitment.status === "Ready for Pickup" || commitment.status === "Ongoing") {
      periods.push({ startDate: commitment.startDate, endDate: commitment.endDate })
    } else if (commitment.status === "Overdue") {
      periods.push({
        startDate: commitment.startDate,
        endDate: requestedEndDate > commitment.endDate ? requestedEndDate : commitment.endDate,
      })
    } else if (commitment.status === "Returned" || commitment.status === "Clearance") {
      periods.push({
        startDate: commitment.startDate,
        endDate: commitment.endDate > today ? commitment.endDate : today,
      })
    }
  }
  return periods
}

export function requiredUnitsForBooking(
  commitments: ItemCommitment[],
  requested: RentalPeriod,
  today: string,
) {
  return maximumConcurrentRentals([
    ...blockingPeriodsForItem(commitments, requested.endDate, today),
    requested,
  ])
}

export const RESERVATION_CONFLICT_STATUSES = ["Approved", "Ready for Pickup"] as const

export type ReservationCommitment = RentalPeriod & {
  id: string
  status: string
}

export type UnfulfillableReservation = ReservationCommitment & {
  /** Most reservations that need a unit on any single day of this reservation's own period. */
  peakConcurrentReservations: number
  /** Fewest rentable units free on any day of this reservation's own period. */
  availableUnits: number
}

export function getAvailableRentableUnits(input: {
  inventoryCount: number
  damagedCount: number
  heldUnits: number
}) {
  const inventory = Math.max(0, input.inventoryCount)
  const damaged = Math.min(Math.max(0, input.damagedCount), inventory)
  return Math.max(0, inventory - damaged - Math.max(0, input.heldUnits))
}

function peakConcurrencyWithin(reservation: RentalPeriod, reservations: ReservationCommitment[]) {
  const clipped = reservations.flatMap((candidate) => {
    const startDate = candidate.startDate > reservation.startDate ? candidate.startDate : reservation.startDate
    const endDate = candidate.endDate < reservation.endDate ? candidate.endDate : reservation.endDate
    return startDate <= endDate ? [{ startDate, endDate }] : []
  })
  return maximumConcurrentRentals(clipped)
}

function sortUnfulfillableReservations(reservations: UnfulfillableReservation[]) {
  return reservations.sort(
    (a, b) =>
      a.startDate.localeCompare(b.startDate)
      || a.endDate.localeCompare(b.endDate)
      || a.id.localeCompare(b.id),
  )
}

function upcomingReservations(
  reservations: ReadonlyArray<ReservationCommitment>,
  today: string,
) {
  return reservations.filter(
    (reservation) =>
      (RESERVATION_CONFLICT_STATUSES as readonly string[]).includes(reservation.status)
      && reservation.endDate >= today,
  )
}

function inclusiveCalendarDates(period: RentalPeriod) {
  const dates: string[] = []
  let date = period.startDate
  while (date <= period.endDate) {
    dates.push(date)
    date = nextCalendarDate(date)
  }
  return dates
}

/**
 * Lists approved / ready-for-pickup reservations that cannot all be served with the units
 * available right now. A reservation is only flagged when demand on at least one day of its own
 * period exceeds availableUnits, so reservations on separate dates never trigger warnings.
 */
export function findUnfulfillableReservations(input: {
  availableUnits: number
  reservations: ReadonlyArray<ReservationCommitment>
  today: string
}): UnfulfillableReservation[] {
  const upcoming = upcomingReservations(input.reservations, input.today)

  return sortUnfulfillableReservations(
    upcoming
      .map((reservation) => ({
        ...reservation,
        peakConcurrentReservations: peakConcurrencyWithin(reservation, upcoming),
        availableUnits: input.availableUnits,
      }))
      .filter((reservation) => reservation.peakConcurrentReservations > input.availableUnits),
  )
}

/**
 * Same check as findUnfulfillableReservations, but availability is evaluated for each day of a
 * reservation's own period instead of subtractively from stock held right now. An ongoing rental
 * only reduces availability on its agreed dates, while overdue units and units still awaiting
 * clearance keep protecting the dates they cover. This prevents a rental that ends before a future
 * reservation from being counted as a shortage for that reservation.
 */
export function findUnfulfillableReservationsForInventory(input: {
  inventoryCount: number
  damagedCount: number
  heldCommitments: ReadonlyArray<ItemCommitment>
  reservations: ReadonlyArray<ReservationCommitment>
  today: string
}): UnfulfillableReservation[] {
  const upcoming = upcomingReservations(input.reservations, input.today)
  const results: UnfulfillableReservation[] = []

  for (const reservation of upcoming) {
    const dates = inclusiveCalendarDates(reservation)
    if (dates.length === 0) continue
    const heldPeriods = blockingPeriodsForItem(input.heldCommitments, reservation.endDate, input.today)

    let peak = 0
    let minimumAvailable = Number.POSITIVE_INFINITY
    let conflicts = false

    for (const date of dates) {
      const concurrent = upcoming.filter(
        (candidate) => candidate.startDate <= date && date <= candidate.endDate,
      ).length
      const heldOnDate = heldPeriods.filter(
        (period) => period.startDate <= date && date <= period.endDate,
      ).length
      const availableOnDate = getAvailableRentableUnits({
        inventoryCount: input.inventoryCount,
        damagedCount: input.damagedCount,
        heldUnits: heldOnDate,
      })

      peak = Math.max(peak, concurrent)
      minimumAvailable = Math.min(minimumAvailable, availableOnDate)
      if (concurrent > availableOnDate) conflicts = true
    }

    if (conflicts) {
      results.push({
        ...reservation,
        peakConcurrentReservations: peak,
        availableUnits: minimumAvailable,
      })
    }
  }

  return sortUnfulfillableReservations(results)
}
