import { Effect, Result } from "effect"
import type { PublishError } from "./errors.ts"
import type { Post, Published } from "./post.ts"
import type { Publisher } from "./publisher.ts"

/** Publishes to every platform at once. One platform failing never blocks the others. */
export const publishAll = (
  publishers: ReadonlyArray<Publisher>,
  post: Post,
): Effect.Effect<ReadonlyArray<Result.Result<Published, PublishError>>> =>
  Effect.forEach(publishers, (p) => Effect.result(p.publish(post)), {
    concurrency: "unbounded",
  })

export const describeResult = (
  publishers: ReadonlyArray<Publisher>,
  results: ReadonlyArray<Result.Result<Published, PublishError>>,
): string =>
  results
    .map((result, i) => {
      const platform = publishers[i]?.platform ?? "unknown"

      return Result.match(result, {
        onSuccess: (p) => `✅ **${platform}**${p.url ? ` — ${p.url}` : ""}`,
        onFailure: (e) => `❌ **${platform}** (${e.reason}) — ${e.message}`,
      })
    })
    .join("\n")
