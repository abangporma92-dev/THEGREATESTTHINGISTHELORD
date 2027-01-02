import { drizzle } from "drizzle-orm/node-postgres"
import { Pool } from "pg"
import * as schema from "./schema"

import { verifyPreviewBackend } from "@/lib/backend-environment"

verifyPreviewBackend(process.env)

const connectionString = process.env.DATABASE_URL

export const pool = new Pool({
  connectionString,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
})

export const db = drizzle(pool, { schema })
