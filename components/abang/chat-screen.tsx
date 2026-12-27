"use client"

import { useMemo, useState } from "react"
import { Archive, ArchiveRestore, ArrowRight, LoaderCircle, MessageCircle, Send } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { StatusBadge } from "./ui"
import type { AccountType, RentalRequest } from "@/lib/abang"
import { isMessagingOpen } from "@/lib/rental-lifecycle"

export function ChatScreen({
  requests,
  accountType,
  onSendMessage,
  onSetChatArchived,
  onOpenRequest,
  onBrowseItems,
}: {
  requests: RentalRequest[]
  accountType: AccountType
  onSendMessage: (requestId: string, text: string) => Promise<boolean>
  onSetChatArchived: (requestId: string, archived: boolean) => Promise<boolean>
  onOpenRequest: (request: RentalRequest) => void
  onBrowseItems: () => void
}) {
  const [activeThread, setActiveThread] = useState<string | null>(null)
  const [showArchivedChats, setShowArchivedChats] = useState(false)
  const [pendingArchiveId, setPendingArchiveId] = useState<string | null>(null)
  const sortedRequests = useMemo(
    () => [...requests].sort((a, b) => b.messages.length - a.messages.length),
    [requests],
  )
  const visibleRequests = sortedRequests.filter((request) =>
    accountType === "individual" ? request.chatArchived === showArchivedChats : true,
  )

  async function updateChatArchive(request: RentalRequest) {
    if (pendingArchiveId) return
    setPendingArchiveId(request.id)
    try {
      if (await onSetChatArchived(request.id, !request.chatArchived)) setActiveThread(null)
    } finally {
      setPendingArchiveId(null)
    }
  }

  return (
    <main className="flex min-h-full flex-col gap-4 px-4 pb-5 pt-3">
      <header>
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">Stay in touch</p>
        <h1 className="mt-1 text-[22px] font-semibold leading-tight tracking-tight text-foreground">Messages</h1>
        <p className="mt-1 text-xs text-muted-foreground">Conversations about your rental requests.</p>
      </header>

      {accountType === "individual" ? (
        <div className="flex gap-1 rounded-xl bg-muted p-1" role="group" aria-label="Chat view">
          {[
            { archived: false, label: "Inbox" },
            { archived: true, label: "Archived" },
          ].map((view) => (
            <button
              key={view.label}
              type="button"
              aria-pressed={showArchivedChats === view.archived}
              onClick={() => setShowArchivedChats(view.archived)}
              className={cn(
                "flex-1 rounded-lg px-3 py-2 text-[11px] font-semibold transition-colors",
                showArchivedChats === view.archived ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {view.label}
            </button>
          ))}
        </div>
      ) : null}

      {visibleRequests.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card px-6 py-10 text-center">
          <div className="grid size-12 place-items-center rounded-full bg-muted text-foreground">
            <MessageCircle aria-hidden="true" className="size-5" />
          </div>
          <h2 className="mt-4 text-sm font-semibold text-foreground">
            {accountType === "individual" && showArchivedChats
              ? "No archived chats yet"
              : sortedRequests.length === 0
                ? "No conversations yet"
                : "No active chats"}
          </h2>
          <p className="mt-1 max-w-[220px] text-xs leading-relaxed text-muted-foreground">
            {accountType === "individual" && showArchivedChats
              ? "Chats you archive after a completed rental will appear here."
              : "Messages with " + (accountType === "owner" ? "renters" : "store owners") + " will appear here after you request an item."}
          </p>
          {accountType === "individual" && sortedRequests.length === 0 && !showArchivedChats ? (
            <Button type="button" size="sm" className="mt-5" onClick={onBrowseItems}>
              Find an item <ArrowRight data-icon="inline-end" />
            </Button>
          ) : null}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {visibleRequests.map((request) => {
            const isExpanded = activeThread === request.id
            const lastMessage = request.messages[request.messages.length - 1]
            return (
              <li key={request.id} className="overflow-hidden rounded-2xl border border-border bg-card shadow-[0_4px_14px_rgba(15,23,42,0.04)]">
                <button
                  type="button"
                  onClick={() => setActiveThread(isExpanded ? null : request.id)}
                  aria-expanded={isExpanded}
                  className="flex w-full items-center gap-3 p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-foreground">
                    {request.itemName.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-foreground">{request.itemName}</span>
                      <StatusBadge status={request.status} className="shrink-0 px-2 py-0.5 text-[9px]" />
                    </span>
                    <span className="mt-1 block truncate text-[10px] text-muted-foreground">
                      {lastMessage?.text || `Rental request with ${request.store}`}
                    </span>
                  </span>
                  <ArrowRight aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                </button>

                {isExpanded ? (
                  <div className="border-t border-border bg-secondary/50 p-3">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <p className="text-[10px] text-muted-foreground">
                        {accountType === "owner" ? request.customerName : request.store}
                      </p>
                      <button
                        type="button"
                        onClick={() => onOpenRequest(request)}
                        className="text-[10px] font-semibold text-foreground underline decoration-border underline-offset-2"
                      >
                        View request
                      </button>
                    </div>
                    <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
                      {request.messages.length === 0 ? (
                        <p className="rounded-xl bg-card px-3 py-2 text-[11px] text-muted-foreground">
                          Start the conversation about dates, pickup, or item details.
                        </p>
                      ) : request.messages.map((message) => {
                        const mine = message.sender === (accountType === "owner" ? "owner" : "renter")
                        return (
                          <div key={message.id} className={`max-w-[88%] rounded-xl px-3 py-2 text-[11px] ${mine ? "ml-auto bg-primary text-primary-foreground" : "mr-auto bg-card text-foreground"}`}>
                            <p className="mb-0.5 text-[9px] font-semibold opacity-75">{message.senderName}</p>
                            <p className="leading-relaxed">{message.text}</p>
                          </div>
                        )
                      })}
                    </div>
                    {isMessagingOpen(request.status) ? (
                      <MessageComposer requestId={request.id} onSend={onSendMessage} />
                    ) : (
                      <p className="mt-3 text-center text-[10px] text-muted-foreground">This rental conversation is closed.</p>
                    )}
                    {accountType === "individual" && request.status === "Completed" ? (
                      <div className="mt-3 flex justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void updateChatArchive(request)}
                          disabled={pendingArchiveId !== null}
                          aria-busy={pendingArchiveId === request.id}
                        >
                          {pendingArchiveId === request.id ? (
                            <LoaderCircle data-icon="inline-start" aria-hidden="true" className="animate-spin" />
                          ) : request.chatArchived ? (
                            <ArchiveRestore data-icon="inline-start" aria-hidden="true" />
                          ) : (
                            <Archive data-icon="inline-start" aria-hidden="true" />
                          )}
                          {pendingArchiveId === request.id ? "Updating..." : request.chatArchived ? "Restore chat" : "Archive chat"}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}

function MessageComposer({
  requestId,
  onSend,
}: {
  requestId: string
  onSend: (requestId: string, text: string) => Promise<boolean>
}) {
  const [text, setText] = useState("")
  const [isSending, setIsSending] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = text.trim()
    if (!message || isSending) return
    setIsSending(true)
    try {
      if (await onSend(requestId, message)) setText("")
    } finally {
      setIsSending(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 flex gap-2">
      <label htmlFor={`chat-message-${requestId}`} className="sr-only">Message</label>
      <input
        id={`chat-message-${requestId}`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
            event.preventDefault()
          }
        }}
        placeholder="Write a message..."
        className="min-w-0 flex-1 rounded-full border border-input bg-card px-3 py-2 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      />
      <Button type="submit" size="sm" aria-label="Send message" disabled={!text.trim() || isSending} aria-busy={isSending} className="size-9 shrink-0 rounded-full p-0">
        {isSending ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" className="size-4" />}
      </Button>
    </form>
  )
}
