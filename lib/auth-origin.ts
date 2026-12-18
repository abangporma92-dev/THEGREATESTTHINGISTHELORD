import "server-only"

const localOrigins = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://[::1]:3000",
]

// Keep the preview origin exact; do not trust a wildcard on the shared v0.build domain.
const v0PreviewOrigins = [
  "https://porma-phase-1-backend-strengthening-perood-web-7000302b951462ad.v0.build",
]

function normalizeConfiguredOrigin(value: string | undefined, defaultProtocol = "https:") {
  const candidate = value?.trim()
  if (!candidate) return null

  try {
    const url = new URL(candidate.includes("://") ? candidate : `${defaultProtocol}//${candidate}`)
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    return url.origin
  } catch {
    return null
  }
}

function getConfiguredOrigins() {
  const listedOrigins = (process.env.APP_ORIGINS ?? "").split(",")

  return [
    process.env.APP_ORIGIN,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.V0_RUNTIME_URL,
    process.env.V0_DEV_APP_URL,
    process.env.V0_BUILD_URL,
    process.env.V0_SANDBOX_URL,
    ...listedOrigins,
  ]
    .map((value) => normalizeConfiguredOrigin(value))
    .filter((value): value is string => value !== null)
}

function firstHeaderValue(value: string | null) {
  return value?.split(",")[0]?.trim().toLowerCase() || null
}

/**
 * The host the browser actually addressed. On Vercel this header is set by the edge network
 * and covers every domain attached to the deployment (production alias, custom domains,
 * deployment URLs), which is why exact env-based allowlists kept missing the shared link.
 */
function getAddressedHost(request: Request) {
  return firstHeaderValue(request.headers.get("x-forwarded-host")) ?? firstHeaderValue(request.headers.get("host"))
}

export function isTrustedAppOrigin(request: Request) {
  const requestOrigin = request.headers.get("origin")
  if (!requestOrigin || requestOrigin === "null") return false

  let parsedOrigin: URL
  try {
    parsedOrigin = new URL(requestOrigin)
    if (
      (parsedOrigin.protocol !== "https:" && parsedOrigin.protocol !== "http:") ||
      parsedOrigin.origin !== requestOrigin
    ) {
      return false
    }
  } catch {
    return false
  }

  const trustedOrigins = new Set([
    ...localOrigins,
    ...v0PreviewOrigins,
    ...getConfiguredOrigins(),
  ])
  if (trustedOrigins.has(parsedOrigin.origin)) return true

  // Same-origin check: a cross-site page cannot make the browser send a matching Origin.
  const addressedHost = getAddressedHost(request)
  if (!addressedHost || parsedOrigin.host.toLowerCase() !== addressedHost) return false

  const isLocalHost = parsedOrigin.hostname === "localhost" || parsedOrigin.hostname === "127.0.0.1"
  return parsedOrigin.protocol === "https:" || isLocalHost
}
