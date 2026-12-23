import "server-only"

const localOrigins = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://[::1]:3000",
]

type AddressedAuthority = {
  host: string
  protocol: "http" | "https" | null
}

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

function parseOriginHeader(value: string | null) {
  if (!value || value === "null") return null

  try {
    const url = new URL(value)
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.origin !== value) return null
    return url
  } catch {
    return null
  }
}

function splitOutsideQuotes(value: string, delimiter: string) {
  const parts: string[] = []
  let current = ""
  let quoted = false
  let escaped = false

  for (const character of value) {
    if (escaped) {
      current += character
      escaped = false
      continue
    }
    if (quoted && character === "\\") {
      current += character
      escaped = true
      continue
    }
    if (character === '"') {
      quoted = !quoted
      current += character
      continue
    }
    if (character === delimiter && !quoted) {
      parts.push(current)
      current = ""
      continue
    }
    current += character
  }

  parts.push(current)
  return parts
}

function toAuthority(hostValue: string | null | undefined, protocol: string | null): AddressedAuthority | null {
  let host = hostValue?.trim()
  if (!host) return null
  if (host.startsWith('"') && host.endsWith('"') && host.length >= 2) {
    host = host.slice(1, -1).replace(/\\(.)/g, "$1")
  }
  if (!host || /[\s/?#@\\"]/.test(host)) return null

  const normalizedProtocol = protocol?.trim().toLowerCase().replace(/:$/, "")
  return {
    host,
    protocol: normalizedProtocol === "http" || normalizedProtocol === "https" ? normalizedProtocol : null,
  }
}

/**
 * RFC 7239 `Forwarded` carries the host the browser actually addressed. The Vercel
 * preview tunnel rewrites `Host` and `X-Forwarded-Host` to the internal sandbox
 * hostname (sb-….vercel.run) and keeps the public v0 preview address only in
 * `Forwarded: host=…;proto=https`, so both places must be read.
 */
function parseForwardedHeader(value: string | null): AddressedAuthority[] {
  if (!value) return []

  return splitOutsideQuotes(value, ",").flatMap((element) => {
    let host: string | null = null
    let protocol: string | null = null

    for (const pair of splitOutsideQuotes(element, ";")) {
      const separator = pair.indexOf("=")
      if (separator === -1) continue
      const key = pair.slice(0, separator).trim().toLowerCase()
      const pairValue = pair.slice(separator + 1).trim()
      if (key === "host") host = pairValue
      if (key === "proto") protocol = pairValue
    }

    const authority = toAuthority(host, protocol)
    return authority ? [authority] : []
  })
}

function headerList(value: string | null) {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function getAddressedAuthorities(request: Request): AddressedAuthority[] {
  const forwardedProtos = headerList(request.headers.get("x-forwarded-proto"))
  const protocol = forwardedProtos.length === 1 ? forwardedProtos[0] : null

  const hostAuthority = toAuthority(request.headers.get("host"), protocol)

  return [
    ...parseForwardedHeader(request.headers.get("forwarded")),
    ...headerList(request.headers.get("x-forwarded-host")).flatMap((host) => toAuthority(host, protocol) ?? []),
    ...(hostAuthority ? [hostAuthority] : []),
  ]
}

function isLocalHostname(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
}

function originMatchesAuthority(origin: URL, authority: AddressedAuthority) {
  if (authority.protocol) {
    if (origin.protocol !== `${authority.protocol}:`) return false
    if (authority.protocol === "http" && !isLocalHostname(origin.hostname)) return false
  } else if (origin.protocol !== "https:" && !isLocalHostname(origin.hostname)) {
    return false
  }

  try {
    const candidate = new URL(`${origin.protocol}//${authority.host}`)
    if (candidate.username || candidate.password || candidate.pathname !== "/" || candidate.search || candidate.hash) {
      return false
    }
    return candidate.host.toLowerCase() === origin.host.toLowerCase()
  } catch {
    return false
  }
}

export function isTrustedAppOrigin(request: Request) {
  const origin = parseOriginHeader(request.headers.get("origin"))
  if (!origin) return false

  const trustedOrigins = new Set([...localOrigins, ...getConfiguredOrigins()])
  if (trustedOrigins.has(origin.origin)) return true

  // Fetch Metadata is set by the browser and cannot be forged by page scripts, so the
  // forwarded-host fallback is only considered for a request the browser itself labels
  // same-origin. This keeps forged Forwarded / X-Forwarded-Host values from being trusted.
  if (request.headers.get("sec-fetch-site")?.trim().toLowerCase() !== "same-origin") return false

  // Same-origin check: the browser's Origin must match the host it addressed. Browser scripts
  // cannot set Forwarded / X-Forwarded-Host / Host on a cross-site request, so a cross-site page
  // cannot make these match its own Origin.
  return getAddressedAuthorities(request).some((authority) => originMatchesAuthority(origin, authority))
}
