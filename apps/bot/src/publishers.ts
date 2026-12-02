import { Effect } from "effect"
import type { Publisher } from "@cm/core"
import { Instagram } from "@cm/instagram"
import { LinkedIn } from "@cm/linkedin"
import type { AccountConfig, Platform } from "./account-schema.ts"
import { hasAccountToken } from "./accounts.ts"

export interface ApiVersions {
  readonly linkedin: string
  readonly instagram: string
}

/** One publisher per platform the Discord user has connected. */
export const makePublishers = Effect.fnUntraced(function* (
  account: AccountConfig,
  versions: ApiVersions,
) {
  const publishers: Array<Publisher & { readonly platform: Platform }> = []

  if (hasAccountToken(account.linkedin)) {
    const linkedin = yield* LinkedIn.pipe(
      Effect.provide(
        LinkedIn.layer({
          accessToken: account.linkedin,
          apiVersion: versions.linkedin,
        }),
      ),
    )
    publishers.push({ platform: "linkedin", publish: linkedin.publish })
  }

  if (hasAccountToken(account.instagram)) {
    const instagram = yield* Instagram.pipe(
      Effect.provide(
        Instagram.layer({
          accessToken: account.instagram,
          apiVersion: versions.instagram,
        }),
      ),
    )
    publishers.push({ platform: "instagram", publish: instagram.publish })
  }

  return publishers
})
