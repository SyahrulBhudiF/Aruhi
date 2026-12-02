import type { Effect } from "effect"
import type { PublishError } from "./errors.ts"
import type { Platform, Post, Published } from "./post.ts"

export interface Publisher {
  readonly platform: Platform
  readonly publish: (post: Post) => Effect.Effect<Published, PublishError>
}
