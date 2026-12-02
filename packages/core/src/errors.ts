import { Data } from "effect"
import type { Platform } from "./post.ts"

export class PublishError extends Data.TaggedError("PublishError")<{
  readonly platform: Platform
  readonly reason: "auth" | "rate_limit" | "rejected" | "network"
  readonly message: string
}> {}
