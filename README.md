# Pormá / ABANG

Pormá is the existing peer-to-peer rental and inventory application for the ABANG research study. Individual renters can browse shop listings, request rentals, message shop owners, track rental status, and leave reviews. Shop owners can manage listings and inventory, review requests, coordinate returns, and view rental history.

This repository improves the existing prototype; it does not replace its branding or introduce later-phase payment, identity-verification, or agreement flows.

## Technology

- Next.js App Router, React, and TypeScript
- Tailwind CSS
- Neon Postgres with Drizzle ORM
- Neon Auth
- Vercel Blob for private listing photographs
- Next.js Server Actions and Route Handlers
- SWR for rental-overview refresh and synchronization

## Application structure

- `app/` — App Router pages and API Route Handlers
- `components/abang/` — renter and owner screens, forms, and rental UI
- `lib/auth/` — Neon Auth server/client setup
- `lib/db/` — Drizzle connection and schema
- `lib/rental-actions.ts` — authenticated rental, messaging, status, review, and notification actions
- `lib/inventory-actions.ts` and `lib/store-items.ts` — owner inventory/listing operations and catalog reads
- `lib/rental-data.ts` and `lib/rental-availability.ts` — authorized rental overview and inclusive-date inventory calculations
- `app/api/auth/[...path]/route.ts` — Neon Auth handler
- `app/api/store-items/route.ts` — authenticated shop listing creation
- `app/api/store-items/photo/route.ts` — authenticated owner photo replacement
- `app/api/store-items/image/route.ts` — authenticated delivery of private Blob images
- `scripts/001-create-tables.sql` — fresh-database schema
- `scripts/002-phase1-integrity.sql` — additive Phase 1 migration for an existing database

## Database tables

- `user_profiles` — app account type and renter/shop profile fields
- `store_items` — shop-owned listings, inventory, availability, activation, and private image pathnames
- `rental_requests` — renter/owner transaction history and current Phase 1 status
- `rental_messages` — messages scoped to an authorized rental
- `rental_reviews` — item and renter reviews, unique per reviewer/type/request
- `notifications` — per-user rental, message, and status notifications

The Neon Auth service owns the separate `neon_auth` schema. Application code does not read authentication credential tables directly.

## Setup

Requirements: Node.js 20.9 or newer and pnpm.

1. Install dependencies with `pnpm install`.
2. Configure the environment variables listed in `.env.example`. In Vercel, Neon and Blob integrations provide their credentials; keep them out of source control.
3. For a new database, apply `scripts/001-create-tables.sql` once.
4. For an existing database, review the preflight checks below, then apply `scripts/002-phase1-integrity.sql` in order through an authorized SQL migration workflow. The migration is additive; it does not delete or rewrite application rows. It adds `store_items.is_active` when missing, integrity checks, indexes, and `NOT VALID` foreign keys so existing historical rows are preserved. Validate those foreign keys after separately reviewing any legacy exceptions.
5. Start the development app with `pnpm dev`.

Before adding the unique review index or foreign keys to an existing database, check for conflicting keys and orphaned records. This example returns counts only:

```sql
SELECT
  (SELECT count(*) FROM (
    SELECT request_id, reviewer_user_id, review_type
    FROM public.rental_reviews
    GROUP BY request_id, reviewer_user_id, review_type
    HAVING count(*) > 1
  ) AS duplicate_groups) AS duplicate_review_groups,
  (SELECT count(*) FROM public.rental_messages AS m
    WHERE NOT EXISTS (SELECT 1 FROM public.rental_requests AS r WHERE r.id = m.request_id)
  ) AS orphan_message_rows,
  (SELECT count(*) FROM public.rental_reviews AS rv
    WHERE NOT EXISTS (SELECT 1 FROM public.rental_requests AS r WHERE r.id = rv.request_id)
  ) AS orphan_review_rows;
```

Do not delete historical rows to make a migration pass. Review any non-zero results and approve a separate cleanup before changing that data. When using the Neon MCP, execute migration statements individually.

## Environment variables

See `.env.example` for safe placeholders only.

- `DATABASE_URL` — Neon PostgreSQL connection for Drizzle
- `NEON_AUTH_BASE_URL` — Neon Auth endpoint
- `BLOB_READ_WRITE_TOKEN` — supplied by the Vercel Blob integration
- `NEON_AUTH_COOKIE_SECRET` — optional app cookie secret; if configured, use a random value at least 32 characters long
- `APP_ORIGIN` — optional exact origin for a custom app domain not covered by Vercel's deployment environment
- `APP_ORIGINS` — optional comma-separated list of additional exact origins (for example a new preview address) trusted for upload checks

Upload routes verify the browser `Origin` against the origin allowlist above, or against the host the browser actually addressed (the `Forwarded` host, `X-Forwarded-Host`, or `Host` header). The Vercel preview tunnel keeps the public preview address in the `Forwarded` header, so a preview URL change is handled by that header or by `APP_ORIGINS` without editing source code. Never commit `.env.local` or `.env.development.local`.

## Development and checks

```bash
pnpm dev
pnpm exec tsc --noEmit
pnpm build
```

There is no automated test script in `package.json` yet. Use the acceptance checklist below for authorized end-to-end testing; use independent test accounts and test listings, not shared demo identities.

## Server actions

`lib/rental-actions.ts` exports the server-side operations for refreshing a user's overview, creating a rental request, sending a message, approving/declining, recording returns, completing rentals, managing owner history and renter chat archives, submitting reviews, and marking notifications read. Each operation derives the actor from the Neon Auth session and scopes protected reads/writes to the transaction participants or owner.

`lib/inventory-actions.ts` exports owner-only item updates and deactivation. Listings with history are deactivated rather than physically deleted.

## Implemented Phase 1 reliability controls

- Rental dates are validated as real calendar dates and interpreted against the Manila local date.
- Reservations use inclusive date ranges, a maximum-overlap inventory calculation, and a transaction that locks the item row before checking capacity.
- Approval, decline, return, stock changes, and reservation creation use consistent item locking where they affect inventory commitments.
- Approval is limited to pending requests and preserves the existing message-before-approval requirement.
- Status notifications use stable identifiers and are inserted in the same transaction as the status change.
- Profile, listing, rental, chat, review, and notification operations verify the authenticated user and their role/participation on the server.
- Listing photo uploads require a trusted same-origin request, owner authorization, an allowlisted image type, and a 4 MiB size limit. The trusted origin is the exact configured/Vercel/v0 origin or the host the browser actually addressed (`x-forwarded-host`), so every domain attached to a deployment works without wildcards. Cross-site requests still fail with "This request did not come from the app."
- Photos are stored with public Blob access when the connected store is public, and fall back to private access (served through the authenticated `/api/store-items/image` route) when the store is private.
- The item catalog is revalidated with SWR every 10 seconds, on window focus, on reconnect, and after every owner change, so other devices receive new listings, photos, prices, stock, and availability from the database without a full page reload.
- Listing creation, reservations, and messages carry a client-generated idempotency ID. A double-click or network retry of the same attempt returns the original record instead of creating a duplicate; a new attempt gets a new ID.
- Reducing stock below existing approved or pending commitments returns a specific error naming the reservations that block the reduction, instead of a permission error.

## Phase 2 scope

Account verification, payment recording/processing, electronic agreements, and additional rental stages are intentionally not implemented in Phase 1. They must be designed and reviewed before use in the research workflow.

## Acceptance checklist

For each flow, record **Passed**, **Failed**, or **Not Executed**. Do not use production research data for test mutations.

1. Existing users can sign in.
2. New users can register.
3. Shop owners can create listings.
4. Shop owners can edit their own listings.
5. Renters can search and view active items.
6. Renters can submit valid reservations.
7. Conflicting reservations are rejected when stock is insufficient.
8. Non-conflicting reservations remain available.
9. Simultaneous reservations cannot exceed stock.
10. Shop owners can approve pending requests.
11. Shop owners can decline pending requests.
12. Invalid status transitions are rejected.
13. Unauthorized users cannot modify another user's transactions.
14. Authorized participants can exchange messages.
15. Notifications persist without duplicate status notifications.
16. Return and completion flows remain operational.
17. Deactivation preserves rental history.
18. Inventory cannot be reduced below existing commitments.
19. Data persists after refresh/restart.
20. TypeScript checking and production builds succeed.
