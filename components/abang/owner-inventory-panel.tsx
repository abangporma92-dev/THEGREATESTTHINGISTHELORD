"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { loadOwnerInventory, loadDressUnitHistory, saveDressUnit, previewUnitUnavailability } from "@/lib/dress-unit-actions"
import type { DamageReportPreview } from "@/lib/abang"
import type { DressUnitStatus, UnitConditionAction } from "@/lib/dress-unit-rules"
import { cn } from "@/lib/utils"

type InventoryItems = Extract<Awaited<ReturnType<typeof loadOwnerInventory>>, { success: true }>["items"]
type Events = Extract<Awaited<ReturnType<typeof loadDressUnitHistory>>, { success: true }>["events"]
type Action = UnitConditionAction | "add" | "reconcile"
type Pending = { action: Action; unitId: string; code: string; requestId?: string }
const labels: Record<Action, string> = { add: "Add physical dresses", damage: "Report damage", repair: "Confirm repair", cleaning: "Send for cleaning", cleaned: "Confirm cleaning complete", retire: "Retire dress", reconcile: "Identify physical dress" }
const states: Record<DressUnitStatus, string> = { available: "Available", held: "Held by rental", damaged: "Damaged / incomplete", cleaning: "Needs cleaning", retired: "Retired" }
const colors: Record<DressUnitStatus, string> = { available: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300", held: "bg-sky-500/10 text-sky-800 dark:text-sky-300", damaged: "bg-rose-500/10 text-rose-800 dark:text-rose-300", cleaning: "bg-amber-500/15 text-amber-800 dark:text-amber-300", retired: "bg-muted text-muted-foreground" }

export function OwnerInventoryPanel({ initialItemId, onChanged, onViewRentals }: { initialItemId?: string; onChanged: () => void; onViewRentals: () => void }) {
  const [items, setItems] = useState<InventoryItems>([])
  const [selected, setSelected] = useState(initialItemId ?? "")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [pending, setPending] = useState<Pending | null>(null)
  const [reason, setReason] = useState("")
  const [quantity, setQuantity] = useState("1")
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState<DamageReportPreview | null>(null)
  const [history, setHistory] = useState<{ code: string; events: Events } | null>(null)
  const [showRetired, setShowRetired] = useState(false)
  const clientId = useRef("")
  const busy = useRef(false)
  const reload = useCallback(async () => {
    setLoading(true)
    const result = await loadOwnerInventory()
    if (result.success) {
      setItems(result.items)
      setSelected(old => result.items.some(i => i.id === old) ? old : result.items[0]?.id ?? "")
      setError("")
    } else { setError(result.error); setItems([]) }
    setLoading(false)
  }, [])
  useEffect(() => { void reload() }, [reload])
  const item = items.find(i => i.id === selected)
  const blocked = !!item?.issue || !!item?.unassigned.length || !item?.isActive
  const counts = item?.units.reduce((acc, u) => { acc[u.status]++; return acc }, { available: 0, held: 0, damaged: 0, cleaning: 0, retired: 0 })
  function start(action: Action, unitId = "", code = "", requestId?: string) {
    setPending({ action, unitId, code, requestId }); setReason(""); setQuantity("1"); setConfirmed(false); setPreview(null); setError(""); setNotice(""); setHistory(null); clientId.current = crypto.randomUUID()
  }
  const pendingUnit = item?.units.find(u => u.id === pending?.unitId)
  const requiresPreview = !!pending && (pending.action === "damage" || pending.action === "cleaning") && pendingUnit?.status === "available"
  async function checkConsequences() {
    if (!item || !pending || busy.current) return
    busy.current = true; setSaving(true); setError("")
    try {
      const result = await previewUnitUnavailability(item.id, pending.unitId)
      if (result.success) { setPreview(result.preview); setConfirmed(false) } else setError(result.error)
    } finally { busy.current = false; setSaving(false) }
  }
  async function submit() {
    if (!item || !pending || !confirmed || busy.current || reason.trim().length < 2 || (requiresPreview && !preview)) return
    busy.current = true; setSaving(true); setError("")
    try {
      const result = await saveDressUnit({ ...pending, itemId: item.id, reason, quantity: Number(quantity), confirmed, clientId: clientId.current })
      if (!result.success) { setError(result.error); return }
      setNotice(labels[pending.action] + " saved.")
      setPending(null); setHistory(null); await reload(); onChanged()
    } finally { busy.current = false; setSaving(false) }
  }
  async function showHistory(id: string, code: string) {
    setError(""); setPending(null); setHistory(null)
    const result = await loadDressUnitHistory(id)
    if (result.success) setHistory({ code, events: result.events })
    else setError(result.error)
  }
  return <section className="flex min-w-0 flex-col gap-3" aria-label="Individual dress inventory">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">Physical inventory</h2>
      <Button size="sm" variant="outline" disabled={loading || saving} onClick={() => void reload()}>Refresh</Button>
    </header>
    {loading ? <p role="status" className="text-sm text-muted-foreground">Loading inventory…</p> : null}
    {error ? <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</p> : null}
    {notice ? <p role="status" className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300">{notice}</p> : null}
    {items.length ? <label className="grid gap-1 text-sm font-medium">Listing
      <select value={selected} disabled={saving} onChange={e => { setSelected(e.target.value); setPending(null); setHistory(null); setError(""); setNotice("") }} className="min-w-0 w-full rounded-xl border border-input bg-background p-3 text-sm">
        {items.map(i => <option value={i.id} key={i.id}>{i.name}{i.isActive ? "" : " (archived)"}</option>)}
      </select>
    </label> : !loading && !error ? <p className="text-sm text-muted-foreground">Add a listing first to register physical dresses.</p> : null}
    {item && counts ? <>
      <div className="rounded-2xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Stock breakdown</h3><span className="text-sm font-semibold">{item.inventoryCount} total</span></div>
        <dl className="mt-3 grid grid-cols-2 gap-2">
          {([{ label: "Physically available", count: Math.max(0, counts.available - item.unassigned.length), style: colors.available }, { label: "Held / in inspection", count: counts.held + item.unassigned.length, style: colors.held }, { label: "Damaged / incomplete", count: counts.damaged, style: colors.damaged }, { label: "Needs cleaning", count: counts.cleaning, style: colors.cleaning }]).map(cell => <div key={cell.label} className={cn("rounded-xl p-3", cell.style)}><dt className="text-xs">{cell.label}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{cell.count}</dd></div>)}</dl>
        <p className="mt-2 text-xs text-muted-foreground">Physical availability is not the same as availability for requested dates. Existing reservations still take priority.</p>
        {item.issue ? <p role="alert" className="mt-2 text-sm text-destructive">{item.issue}</p> : null}
        {!item.isActive ? <p className="mt-2 text-sm text-muted-foreground">Archived listing — history only.</p> : null}
      </div>
      {item.unassigned.length ? <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-3">
        <h3 className="font-semibold text-sm">Identify existing rentals</h3>
        <p className="text-xs">These rentals predate dress codes. Match each actual physical dress to its rental; do not guess. Other inventory edits and new pickups are blocked until reconciliation.</p>
        {item.unassigned.map(r => <div key={r.id} className="space-y-1"><p className="text-sm font-medium">{r.customerName} · {r.status}</p><p className="text-xs">{r.startDate} – {r.endDate}</p><select aria-label={`Identify dress for ${r.customerName}`} value="" disabled={!!item.issue || !item.isActive || saving} onChange={e => { const u = item.units.find(u => u.id === e.target.value); if (u) start("reconcile", u.id, u.code, r.id) }} className="w-full min-w-0 rounded-lg border border-input bg-background p-2 text-sm"><option value="" disabled>Choose verified physical code</option>{item.units.filter(u => u.status === "available").map(u => <option key={u.id} value={u.id}>{u.code}</option>)}</select></div>)}
        <Button size="sm" variant="outline" onClick={onViewRentals}>View rental requests</Button>
      </div> : null}
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Dress records</h3><Button size="sm" disabled={blocked || saving} onClick={() => start("add")}>Add dresses</Button></div>
      <p className="text-xs text-muted-foreground">Attach each code to its actual physical dress. The codes stay the same even if the listing name changes.</p>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} className="accent-primary"/>Show retired dresses</label>
      {pending ? <div className="rounded-xl border border-primary/30 bg-card p-3 space-y-3">
        <h3 className="font-semibold">{labels[pending.action]}{pending.code ? ` · ${pending.code}` : ""}</h3>
        {pending.action === "add" ? <label className="grid gap-1 text-sm">Number of new dresses<input type="number" min={1} max={Math.max(0,1000-item.inventoryCount)} value={quantity} onChange={e => { setQuantity(e.target.value); setConfirmed(false); clientId.current = crypto.randomUUID() }} className="rounded-lg border border-input bg-background p-2"/></label> : null}
        <label className="grid gap-1 text-sm">Reason / condition notes<textarea rows={3} maxLength={500} value={reason} onChange={e => { setReason(e.target.value); setConfirmed(false); clientId.current = crypto.randomUUID() }} className="w-full min-w-0 rounded-lg border border-input bg-background p-2" placeholder={pending.action === "repair" ? "Describe the completed repair and condition check" : "Describe the physical change"}/></label>
        {requiresPreview && !preview ? <Button variant="outline" onClick={() => void checkConsequences()} disabled={saving}>Review inventory consequences</Button> : null}
        {preview ? <div className="rounded-lg bg-amber-500/10 p-3 text-sm"><p>Available now: {preview.availableBefore} → {preview.availableAfter}</p><p>{preview.affectedReservations.length} approved / ready reservations may be affected. Existing reservations are not cancelled.</p>{preview.affectedReservations.map(r => <p key={r.id} className="mt-1 text-xs">{r.customerName} · {r.startDate} – {r.endDate}</p>)}</div> : null}
        <p className="text-xs text-muted-foreground">{pending.action === "retire" ? "Retirement is permanent; rental and condition history will be preserved. Existing commitments must still be covered." : pending.action === "repair" || pending.action === "cleaned" ? "Confirm that the dress is physically fit to rent again." : pending.action === "reconcile" ? "Confirm this is the actual dress connected to the selected existing rental." : "The actual physical condition will be saved and existing reservations checked again."}</p>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={saving || (requiresPreview && !preview)}/>I confirm this physical inventory change.</label>
        <div className="flex flex-wrap gap-2"><Button size="sm" disabled={saving || !confirmed || reason.trim().length < 2 || (requiresPreview && !preview)} onClick={() => void submit()}>{saving ? "Saving…" : "Confirm and save"}</Button><Button size="sm" variant="outline" disabled={saving} onClick={() => setPending(null)}>Cancel</Button></div>
      </div> : null}
      {history ? <div className="rounded-xl border border-border bg-card p-3"><div className="flex justify-between items-center gap-2"><h3 className="font-semibold">History · {history.code}</h3><Button size="sm" variant="outline" onClick={() => setHistory(null)}>Close</Button></div><ol className="mt-3 space-y-3">{history.events.map(e => <li key={e.id} className="border-l-2 border-primary/30 pl-3"><p className="text-sm font-medium">{e.action.replaceAll("_"," ")} · {states[e.toStatus]}</p><p className="text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString("en-PH", {timeZone:"Asia/Manila"})}</p><p className="text-sm break-words">{e.reason}</p>{e.requestId ? <p className="text-xs break-all text-muted-foreground">Rental record: {e.requestId}</p> : null}<p className="text-xs text-muted-foreground">{e.actorUserId ? "Recorded by shop owner" : "Imported by system"}</p></li>)}</ol></div> : null}
      <ul className="space-y-2">{item.units.filter(u => showRetired || u.status !== "retired").map(u => {
        const actions: Action[] = u.status === "available" ? ["damage","cleaning","retire"] : u.status === "damaged" ? ["repair","retire"] : u.status === "cleaning" ? ["cleaned","damage","retire"] : []
        return <li key={u.id} className="rounded-xl border border-border bg-card p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-mono text-sm font-semibold">{u.code}</p><span className={cn("rounded-full px-2 py-1 text-xs font-medium",colors[u.status])}>{u.heldBy ?? (item.unassigned.length && u.status === "available" ? "Unconfirmed" : states[u.status])}</span></div><div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => void showHistory(u.id,u.code)} disabled={saving}>History</Button>{!blocked && actions.map(a => <Button size="sm" variant="outline" key={a} disabled={saving} onClick={() => start(a,u.id,u.code)}>{labels[a]}</Button>)}</div></li>
      })}</ul>
    </> : null}
  </section>
}
