import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { Effect, Redacted } from "effect"
import { describe, expect, it, vi } from "vitest"
import type { Platform } from "./account-schema.ts"
import { AccountStore } from "./account-store.ts"
import { connectedPlatforms, loadAccount, updateAccount } from "./accounts.ts"

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      protected ctx: DurableObjectState,
      protected env: unknown,
    ) {}
  },
}))

const fixtureKey = btoa("A".repeat(32))
const differentFixtureKey = btoa("B".repeat(32))
type Envelope = { iv: Uint8Array; ciphertext: Uint8Array }

const memoryAccounts = (legacy: Record<string, string> = {}) => {
  const databases = new Map<string, DatabaseSync>()
  const instances = new Map<string, AccountStore>()
  const getLegacy = vi.fn(async (key: string) => legacy[key] ?? null)
  const env = {
    CONFIG: { get: getLegacy } as unknown as KVNamespace,
    ACCOUNT_ENCRYPTION_KEY: fixtureKey,
  }

  const accounts = {
    getByName(name: string) {
      const cached = instances.get(name)
      if (cached) return cached
      const db = databases.get(name) ?? new DatabaseSync(":memory:")
      databases.set(name, db)
      const state = {
        id: { name, toString: () => `durable:${name}` },
        storage: {
          sql: {
            exec(sql: string, ...params: SqlStorageValue[]) {
              const stmt = db.prepare(sql)
              stmt.setReturnArrays(true)
              const rows = stmt.all(
                ...params.map((value): SQLInputValue =>
                  value instanceof ArrayBuffer ? new Uint8Array(value) : value,
                ),
              ) as unknown as Array<Array<SqlStorageValue | Uint8Array>>
              return {
                raw: () => ({
                  toArray: () =>
                    rows.map((row) =>
                      row.map((v) => (v instanceof Uint8Array ? v.slice().buffer : v)),
                    ),
                }),
              }
            },
          },
          transactionSync<T>(operation: () => T): T {
            db.exec("BEGIN")
            try {
              const result = operation()
              db.exec("COMMIT")
              return result
            } catch (error) {
              db.exec("ROLLBACK")
              throw error
            }
          },
        },
        blockConcurrencyWhile: (operation: () => Promise<void>) => operation(),
      } as unknown as DurableObjectState
      const store = new AccountStore(state, env)
      instances.set(name, store)
      return store
    },
  } as unknown as DurableObjectNamespace<AccountStore>

  return {
    persisted: {
      get: (id: string) =>
        databases.get(id)?.prepare("SELECT iv, ciphertext FROM account").get() as
          | Envelope
          | undefined,
      set: (id: string, value: Envelope) =>
        databases
          .get(id)!
          .prepare("UPDATE account SET iv = ?, ciphertext = ?")
          .run(value.iv, value.ciphertext),
    },
    getLegacy,
    env,
    accounts,
    restart: () => instances.clear(),
    load: (id: string) => Effect.runPromise(loadAccount(accounts, id)),
    update: (id: string, platform: Platform, token: string | null) =>
      Effect.runPromise(
        updateAccount(accounts, id, platform, token === null ? null : Redacted.make(token)),
      ),
  }
}

describe("accounts", () => {
  it("persists only ciphertext, uses a fresh nonce per write, and isolates users across restarts", async () => {
    const { load, update, persisted, restart } = memoryAccounts()
    await update("111", "linkedin", "example-li-credential")
    const first = persisted.get("111")!
    await update("111", "linkedin", "example-li-credential")
    const second = persisted.get("111")!
    expect(second.iv).toHaveLength(12)
    expect(second.iv).not.toEqual(first.iv)
    expect(second.ciphertext).not.toEqual(first.ciphertext)
    expect(new TextDecoder().decode(second.ciphertext)).not.toContain("example-li-credential")
    await update("222", "instagram", "example-ig-credential")

    restart()
    const firstAccount = await load("111")
    const secondAccount = await load("222")
    expect(Redacted.value(firstAccount.linkedin!)).toBe("example-li-credential")
    expect(firstAccount.instagram).toBeUndefined()
    expect(Redacted.value(secondAccount.instagram!)).toBe("example-ig-credential")
    expect(secondAccount.linkedin).toBeUndefined()
    expect(await load("333")).toEqual({})
  })

  it("lazily copies a legacy record without modifying KV and never resurrects removed tokens", async () => {
    const raw = JSON.stringify({ linkedin: "legacy-token", instagram: null })
    const legacy = { "discord:111": raw }
    const { load, update, getLegacy, persisted, restart } = memoryAccounts(legacy)
    expect(persisted.get("111")).toBeUndefined()
    const migrated = await load("111")
    expect(Redacted.value(migrated.linkedin!)).toBe("legacy-token")
    expect(migrated.instagram).toBeNull()
    expect(persisted.get("111")).toBeDefined()
    expect(await update("111", "linkedin", null)).toBe(true)
    expect(await update("111", "linkedin", null)).toBe(false)

    restart()
    expect(connectedPlatforms(await load("111"))).toEqual([])
    expect(getLegacy.mock.calls).toEqual([["discord:111"]])
    expect(legacy["discord:111"]).toBe(raw)
  })

  it("does not make a legacy miss permanent on a read", async () => {
    const legacy: Record<string, string> = {}
    const { load, persisted } = memoryAccounts(legacy)
    expect(await load("111")).toEqual({})
    expect(persisted.get("111")).toBeUndefined()
    legacy["discord:111"] = JSON.stringify({ instagram: "legacy-token" })
    expect(Redacted.value((await load("111")).instagram!)).toBe("legacy-token")
  })

  it("does not lose concurrent mutations to different platforms, including during migration", async () => {
    const { load, update, getLegacy } = memoryAccounts({
      "discord:111": JSON.stringify({ linkedin: "legacy-token" }),
    })
    await Promise.all([
      update("111", "linkedin", "example-li-credential"),
      update("111", "instagram", "example-ig-credential"),
    ])
    const account = await load("111")
    expect(Redacted.value(account.linkedin!)).toBe("example-li-credential")
    expect(Redacted.value(account.instagram!)).toBe("example-ig-credential")
    getLegacy.mockClear()

    await Promise.all([
      update("111", "instagram", "new-ig-credential"),
      update("111", "linkedin", null),
    ])
    const afterDisconnect = await load("111")
    expect(afterDisconnect.linkedin).toBeUndefined()
    expect(Redacted.value(afterDisconnect.instagram!)).toBe("new-ig-credential")
    expect(getLegacy).not.toHaveBeenCalled()
  })

  it.each([undefined, "not base64!", btoa("short")])(
    "rejects invalid keys before accessing legacy KV (%s)",
    async (key) => {
      const { load, update, persisted, getLegacy, env } = memoryAccounts({
        "discord:111": JSON.stringify({ linkedin: "legacy-token" }),
      })
      env.ACCOUNT_ENCRYPTION_KEY = key!
      await expect(load("111")).rejects.toThrow("Could not read account settings.")
      await expect(update("111", "linkedin", "new-token")).rejects.toThrow(
        "Could not update account settings.",
      )
      expect(getLegacy).not.toHaveBeenCalled()
      expect(persisted.get("111")).toBeUndefined()
    },
  )

  it.each(["tampered ciphertext", "wrong key", "another user's ciphertext"])(
    "fails closed without falling back to legacy KV for %s",
    async (scenario) => {
      const { load, update, env, getLegacy, persisted } = memoryAccounts({
        "discord:111": JSON.stringify({ linkedin: "legacy-token" }),
      })
      await update("111", "linkedin", "new-token")
      getLegacy.mockClear()

      if (scenario === "wrong key") {
        env.ACCOUNT_ENCRYPTION_KEY = differentFixtureKey
      } else if (scenario === "tampered ciphertext") {
        const record = persisted.get("111")!
        record.ciphertext[0] = record.ciphertext[0]! ^ 1
        persisted.set("111", record)
      } else {
        await update("222", "linkedin", "other-users-token")
        getLegacy.mockClear()
        persisted.set("111", persisted.get("222")!)
      }
      const before = structuredClone(persisted.get("111"))
      await expect(load("111")).rejects.toThrow("Could not read account settings.")
      await expect(update("111", "linkedin", null)).rejects.toThrow(
        "Could not update account settings.",
      )
      expect(getLegacy).not.toHaveBeenCalled()
      expect(persisted.get("111")).toEqual(before)
    },
  )

  it("redacts malformed legacy records in both RPC and helper errors", async () => {
    const { load, update, persisted, accounts } = memoryAccounts({
      "discord:111": '{"linkedin":["secret-value"]}',
    })
    await expect(accounts.getByName("111").readAccount()).rejects.toMatchObject({
      message: "Account storage is unavailable.",
    })
    await expect(load("111")).rejects.toMatchObject({ message: "Could not read account settings." })
    await expect(update("111", "linkedin", null)).rejects.toMatchObject({
      message: "Could not update account settings.",
    })
    expect(persisted.get("111")).toBeUndefined()
  })

  it("lists only connected platforms", () => {
    expect(connectedPlatforms({ linkedin: Redacted.make("x") })).toEqual(["linkedin"])
    expect(
      connectedPlatforms({ linkedin: Redacted.make("x"), instagram: Redacted.make("y") }),
    ).toEqual(["linkedin", "instagram"])
    expect(connectedPlatforms({})).toEqual([])
    expect(connectedPlatforms({ linkedin: null, instagram: Redacted.make("") })).toEqual([])
  })
})
