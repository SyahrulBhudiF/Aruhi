import { Effect, Redacted } from "effect"
import type { Publisher } from "@cm/core"
import { makeInstagram } from "@cm/instagram"
import { makeLinkedIn } from "@cm/linkedin"
import type { AccountConfig } from "./accounts.ts"

export interface ApiVersions {
  readonly linkedin: string
  readonly instagram: string
}

/** One publisher per platform the Discord user has connected. */
export const makePublishers = (account: AccountConfig, versions: ApiVersions) =>
  Effect.gen(function* () {
    const publishers: Array<Publisher> = []
    if (account.linkedin)
      publishers.push(
        yield* makeLinkedIn({
          accessToken: Redacted.make(account.linkedin),
          apiVersion: versions.linkedin,
        }),
      )
    if (account.instagram)
      publishers.push(
        yield* makeInstagram({
          accessToken: Redacted.make(account.instagram),
          apiVersion: versions.instagram,
        }),
      )
    return publishers
  })
