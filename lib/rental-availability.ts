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
  commitments: ItemCommitment[],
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
