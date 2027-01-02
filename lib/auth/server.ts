import { createHmac } from "node:crypto"
import { headers } from "next/headers"
import { createNeonAuth } from "@neondatabase/auth/next/server"
import { createAuthServer, extractNeonAuthCookies } from "@neondatabase/auth/server"

import { verifyPreviewBackend } from "@/lib/backend-environment"

verifyPreviewBackend(process.env)

const baseUrl = process.env.NEON_AUTH_BASE_URL
const configuredCookieSecret = process.env.NEON_AUTH_COOKIE_SECRET?.trim()
const databaseUrl = process.env.DATABASE_URL

// Keep cookies stable across instances while deriving a separate key from the database credential.
const cookieSecret =
  configuredCookieSecret && configuredCookieSecret.length >= 32
    ? configuredCookieSecret
    : databaseUrl
      ? createHmac("sha256", databaseUrl).update("neon-auth-cookie-secret-v1").digest("base64url")
      : undefined

const cookieSameSite = process.env.NODE_ENV === "development" ? ("none" as const) : undefined

const client = baseUrl && cookieSecret && databaseUrl
  ? createNeonAuth({
      baseUrl,
      cookies: {
        secret: cookieSecret,
        ...(cookieSameSite ? { sameSite: cookieSameSite } : {}),
      },
    })
  : null

// Server Components render while Next.js is preparing the response, so a session refresh that
// returns Set-Cookie cannot persist through cookies() and Next.js throws "Cookies can only be
// modified in a Server Action or Route Handler". This client validates the session upstream
// but discards refresh cookies, keeping Server Component rendering read-only.
const readOnlyClient = baseUrl && cookieSecret
  ? createAuthServer({
      baseUrl,
      cookieSecret,
      ...(cookieSameSite ? { sameSite: cookieSameSite } : {}),
      context: async () => {
        const headerStore = await headers()
        return {
          getCookies: () => extractNeonAuthCookies(headerStore),
          setCookie: () => {},
          getHeader: (name) => headerStore.get(name) ?? null,
          getOrigin: () => headerStore.get("origin") || headerStore.get("referer")?.split("/").slice(0, 3).join("/") || "",
          getFramework: () => "nextjs",
        }
      },
    })
  : null

export const auth = {
  async getSession() {
    return client ? client.getSession() : { data: null, error: null }
  },
  async getSessionReadOnly() {
    return readOnlyClient ? readOnlyClient.getSession() : { data: null, error: null }
  },
}

export const authHandlers = client?.handler()
