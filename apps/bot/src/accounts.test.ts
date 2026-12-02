import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { connectedPlatforms, loadAccount, saveAccount } from "./accounts.ts"

const memoryKv = () => {
  const data = new Map<string, string>()
  return {
    get: async (key: string) => (data.has(key) ? JSON.parse(data.get(key)!) : null),
    put: async (key: string, value: string) => {
      data.set(key, value)
    },
  } as unknown as KVNamespace
}

describe("accounts", () => {
  it("keeps each Discord user's tokens separate", async () => {
    const kv = memoryKv()
    await Effect.runPromise(saveAccount(kv, "111", { linkedin: "li-token" }))
    await Effect.runPromise(saveAccount(kv, "222", { instagram: "ig-token" }))

    expect(await Effect.runPromise(loadAccount(kv, "111"))).toEqual({ linkedin: "li-token" })
    expect(await Effect.runPromise(loadAccount(kv, "222"))).toEqual({ instagram: "ig-token" })
    expect(await Effect.runPromise(loadAccount(kv, "333"))).toEqual({})
  })

  it("lists only connected platforms", () => {
    expect(connectedPlatforms({ linkedin: "x" })).toEqual(["linkedin"])
    expect(connectedPlatforms({ linkedin: "x", instagram: "y" })).toEqual(["linkedin", "instagram"])
    expect(connectedPlatforms({})).toEqual([])
    expect(connectedPlatforms({ linkedin: null })).toEqual([])
    expect(connectedPlatforms({ linkedin: "" })).toEqual([])
  })
})
