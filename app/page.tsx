import { eq } from "drizzle-orm"
import { AppShell } from "@/components/abang/app-shell"
import { ProfileSetupScreen } from "@/components/abang/profile-setup-screen"
import { RentalApp } from "@/components/abang/rental-app"
import { auth } from "@/lib/auth/server"
import { db } from "@/lib/db"
import { userProfiles } from "@/lib/db/schema"
import { getRentalOverviewForUser } from "@/lib/rental-data"
import { getStoreCatalog } from "@/lib/store-items"
import type { SampleUser } from "@/lib/abang"

export const dynamic = "force-dynamic"

export default async function Page() {
  const { data: session, error } = await auth.getSessionReadOnly()
  if (error) console.error("[v0] Account session lookup failed", error)

  if (!session?.user) {
    return <RentalApp key="signed-out" initialUser={null} />
  }

  const [profile] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, session.user.id))
    .limit(1)

  if (!profile) {
    return (
      <AppShell screen="sign-in" showNavigation={false}>
        <ProfileSetupScreen name={session.user.name?.trim() || session.user.email} />
      </AppShell>
    )
  }

  const user: SampleUser = {
    name: session.user.name?.trim() || session.user.email,
    email: session.user.email,
    type: profile.accountType,
    phone: profile.phone,
    address: profile.address ?? undefined,
    org: profile.storeName ?? undefined,
    storeDescription: profile.storeDescription ?? undefined,
  }
  const [rentalOverview, catalogItems] = await Promise.all([
    getRentalOverviewForUser(session.user.id, { includeShopRating: profile.accountType === "owner" }),
    getStoreCatalog(),
  ])

  return (
    <RentalApp
      key={session.user.id}
      initialUser={user}
      initialItems={catalogItems}
      initialRequests={rentalOverview.requests}
      initialNotifications={rentalOverview.notifications}
      initialReceivedReviews={rentalOverview.receivedReviews}
      initialShopRating={rentalOverview.shopRating}
    />
  )
}
