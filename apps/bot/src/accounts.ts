import { Effect, Redacted, Schema } from "effect"
import { AccountConfigSchema, type AccountConfig, type Platform } from "./account-schema.ts"
import type { AccountStore } from "./account-store.ts"

export class AccountError extends Schema.TaggedError<AccountError>()("AccountError", {
  message: Schema.String,
}) {}

export const PLATFORMS: ReadonlyArray<{ readonly name: string; readonly value: Platform }> = [
  { name: "LinkedIn", value: "linkedin" },
  { name: "Instagram", value: "instagram" },
]

export const platformLabel = (platform: Platform): string =>
  PLATFORMS.find((p) => p.value === platform)?.name ?? platform

const decodeAccount = Schema.decodeUnknownSync(AccountConfigSchema)

export const loadAccount = Effect.fnUntraced(function* (
  accounts: DurableObjectNamespace<AccountStore>,
  userId: string,
) {
  return yield* Effect.tryPromise({
    try: async () => decodeAccount(await accounts.getByName(userId).readAccount()),
    catch: () => new AccountError({ message: "Could not read account settings." }),
  })
})

export const updateAccount = Effect.fnUntraced(function* (
  accounts: DurableObjectNamespace<AccountStore>,
  userId: string,
  platform: Platform,
  token: Redacted.Redacted<string> | null,
) {
  return yield* Effect.tryPromise({
    try: () =>
      accounts
        .getByName(userId)
        .updateAccount(platform, token === null ? null : Redacted.value(token)),
    catch: () => new AccountError({ message: "Could not update account settings." }),
  })
})

export const hasAccountToken = (
  token: AccountConfig[Platform],
): token is Redacted.Redacted<string> => token != null && Redacted.value(token).length > 0

export const connectedPlatforms = (account: AccountConfig): ReadonlyArray<Platform> =>
  PLATFORMS.filter(({ value }) => hasAccountToken(account[value])).map((p) => p.value)
