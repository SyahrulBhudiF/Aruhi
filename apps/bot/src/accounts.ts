import { Effect } from "effect"

export type Platform = "linkedin" | "instagram"

/** The tokens one Discord user has connected. Stored in KV under `discord:<user id>`. */
export interface AccountConfig {
  readonly linkedin?: string | null | undefined
  readonly instagram?: string | null | undefined
}

export const PLATFORMS: ReadonlyArray<{ readonly name: string; readonly value: Platform }> = [
  { name: "LinkedIn", value: "linkedin" },
  { name: "Instagram", value: "instagram" },
]

export const platformLabel = (platform: Platform): string =>
  PLATFORMS.find((p) => p.value === platform)?.name ?? platform

const key = (userId: string) => `discord:${userId}`

export const loadAccount = (kv: KVNamespace, userId: string): Effect.Effect<AccountConfig> =>
  Effect.promise(async () => {
    const stored = await kv.get<AccountConfig>(key(userId), "json")
    return stored ?? {}
  })

export const saveAccount = (
  kv: KVNamespace,
  userId: string,
  account: AccountConfig,
): Effect.Effect<void> => Effect.promise(() => kv.put(key(userId), JSON.stringify(account)))

export const connectedPlatforms = (account: AccountConfig): ReadonlyArray<Platform> =>
  PLATFORMS.filter((p) => Boolean(account[p.value])).map((p) => p.value)

/** Enough of a token to recognise it, without exposing the rest. */
export const maskToken = (token: string): string =>
  token.length <= 10 ? "••••" : `${token.slice(0, 4)}…${token.slice(-4)}`
