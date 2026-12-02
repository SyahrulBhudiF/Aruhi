import { customType, integer, sqliteTable } from "drizzle-orm/sqlite-core"

const binary = customType<{ data: ArrayBuffer }>({ dataType: () => "blob" })

// Each Durable Object has its own database and stores a single encrypted account.
export const accountRecord = sqliteTable("account", {
  id: integer().primaryKey(),
  revision: integer().notNull(),
  iv: binary().notNull(),
  ciphertext: binary().notNull(),
})
