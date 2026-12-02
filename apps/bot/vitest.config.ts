import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [
    {
      name: "drizzle-migration-sql",
      enforce: "pre",
      transform: (sql, id) =>
        id.endsWith(".sql") ? `export default ${JSON.stringify(sql)}` : undefined,
    },
  ],
})
