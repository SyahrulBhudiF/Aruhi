import { Data, Effect, Schema } from "effect"

export type Platform = "linkedin" | "instagram"

/** The tokens one Discord user has connected. Stored in KV under `discord:<user id>`. */
export interface AccountConfig {
  readonly linkedin?: string | null | undefined
  readonly instagram?: string | null | undefined
}

const AccountConfigSchema = Schema.Struct({
  linkedin: Schema.optional(Schema.NullOr(Schema.String)),
  instagram: Schema.optional(Schema.NullOr(Schema.String)),
})

const decodeAccount = Schema.decodeUnknownEffect(Schema.fromJsonString(AccountConfigSchema))

export class AccountError extends Data.TaggedError("AccountError")<{
  readonly message: string
}> {}

export const PLATFORMS: ReadonlyArray<{ readonly name: string; readonly value: Platform }> = [
  { name: "LinkedIn", value: "linkedin" },
  { name: "Instagram", value: "instagram" },
]

export const platformLabel = (platform: Platform): string =>
  PLATFORMS.find((p) => p.value === platform)?.name ?? platform

const key = (userId: string) => `discord:${userId}`

export const loadAccount = Effect.fnUntraced(function* (kv: KVNamespace, userId: string) {
  const raw = yield* Effect.tryPromise({
    try: () => kv.get(key(userId)),
    catch: (e) => new AccountError({ message: `Could not read account settings: ${String(e)}` }),
  })
  if (raw === null) return {}

  return yield* decodeAccount(raw).pipe(
    Effect.mapError(
      (e) => new AccountError({ message: `Stored account settings are invalid: ${e.message}` }),
    ),
  )
})

export const saveAccount = Effect.fnUntraced(function* (
  kv: KVNamespace,
  userId: string,
  account: AccountConfig,
) {
  yield* Effect.tryPromise({
    try: () => kv.put(key(userId), JSON.stringify(account)),
    catch: (e) => new AccountError({ message: `Could not save account settings: ${String(e)}` }),
  })
})

export const connectedPlatforms = (account: AccountConfig): ReadonlyArray<Platform> =>
  PLATFORMS.filter((p) => Boolean(account[p.value])).map((p) => p.value)

/** Enough of a token to recognise it, without exposing the rest. */
export const maskToken = (token: string): string =>
  token.length <= 10 ? "••••" : `${token.slice(0, 4)}…${token.slice(-4)}`
