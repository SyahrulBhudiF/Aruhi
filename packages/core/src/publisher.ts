import type { Effect } from "effect"
import type { PublishError } from "./errors.ts"
import type { Account, Platform, Post, Published } from "./post.ts"

export interface Publisher {
  readonly platform: Platform
  readonly publish: (post: Post) => Effect.Effect<Published, PublishError>
}

/** The shape every platform client exposes. */
export interface PublisherService {
  readonly whoAmI: () => Effect.Effect<Account, PublishError>
  readonly publish: (post: Post) => Effect.Effect<Published, PublishError>
}
