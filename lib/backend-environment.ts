// Preview deployments must not silently inherit production Neon credentials.
// The public endpoint ID is not a secret. Both URLs must use the chosen test branch.
export function verifyPreviewBackend(env: Record<string, string | undefined>) {
  if (env.VERCEL_ENV !== "preview") return
  const endpoint = env.PREVIEW_NEON_ENDPOINT_ID?.trim()
  if (!endpoint || !/^ep-[a-z0-9-]+$/.test(endpoint)) {
    throw new Error("Preview backend is not configured. Set PREVIEW_NEON_ENDPOINT_ID to the isolated Neon test endpoint.")
  }
  let databaseHost = "", authHost = ""
  try {
    databaseHost = new URL(env.DATABASE_URL ?? "").hostname
    authHost = new URL(env.NEON_AUTH_BASE_URL ?? "").hostname
  } catch { throw new Error("Preview backend URLs are missing or invalid.") }
  if (!databaseHost.endsWith(".neon.tech") || !(databaseHost.startsWith(endpoint + ".") || databaseHost.startsWith(endpoint + "-pooler.")) ||
      !authHost.startsWith(endpoint + ".neonauth.") || !authHost.endsWith(".neon.tech")) {
    throw new Error("Preview database and authentication must both point to the configured isolated Neon endpoint.")
  }
}
