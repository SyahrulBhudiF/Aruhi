import { Effect, Redacted } from "effect"
import type { Publisher } from "@cm/core"
import { Instagram } from "@cm/instagram"
import { LinkedIn } from "@cm/linkedin"
import type { AccountConfig, Platform } from "./accounts.ts"

export interface ApiVersions {
  readonly linkedin: string
  readonly instagram: string
}

/** One publisher per platform the Discord user has connected. */
export const makePublishers = (account: AccountConfig, versions: ApiVersions) =>
  Effect.gen(function* () {
    const publishers: Array<Publisher & { readonly platform: Platform }> = []

    if (account.linkedin) {
      const linkedin = yield* LinkedIn.pipe(
        Effect.provide(
          LinkedIn.layer({
            accessToken: Redacted.make(account.linkedin),
            apiVersion: versions.linkedin,
          }),
        ),
      )
      publishers.push({ platform: "linkedin", publish: linkedin.publish })
    }

    if (account.instagram) {
      const instagram = yield* Instagram.pipe(
        Effect.provide(
          Instagram.layer({
            accessToken: Redacted.make(account.instagram),
            apiVersion: versions.instagram,
          }),
        ),
      )
      publishers.push({ platform: "instagram", publish: instagram.publish })
    }

    return publishers
  })
