import type { Effect } from "effect"
import type { PublishError } from "./errors.ts"
import type { Platform, Post, Published } from "./post.ts"

export interface Publisher {
  readonly platform: Platform
  readonly publish: (post: Post) => Effect.Effect<Published, PublishError>
}

/** The shape every platform client exposes, whatever its account type is. */
export interface PublisherService<Account> {
  readonly whoAmI: () => Effect.Effect<Account, PublishError>
  readonly publish: (post: Post) => Effect.Effect<Published, PublishError>
}
