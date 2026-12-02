import { Effect } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import { PublishError } from "./errors.ts"
import type { Platform } from "./post.ts"

const reasonForStatus = (status: number): PublishError["reason"] =>
  status === 401 || status === 403 ? "auth" : status === 429 ? "rate_limit" : "rejected"

/**
 * Runs a request and maps every failure to a `PublishError`.
 * Transient failures (network, 429, 5xx) are retried twice with backoff;
 * other 4xx responses fail immediately because they fail the same way every time.
 */
export const execute = (
  platform: Platform,
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<HttpClientResponse.HttpClientResponse, PublishError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.retryTransient({ times: 2 }))
    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        (e) => new PublishError({ platform, reason: "network", message: e.message }),
      ),
    )
    if (response.status >= 200 && response.status < 300) return response
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
    return yield* new PublishError({
      platform,
      reason: reasonForStatus(response.status),
      message: `${request.method} ${new URL(request.url).pathname} → ${response.status} ${body.slice(0, 300)}`,
    })
  })

export const json = (
  platform: Platform,
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<any, PublishError, HttpClient.HttpClient> =>
  execute(platform, request).pipe(
    Effect.flatMap((r) =>
      r.json.pipe(
        Effect.mapError((e) => new PublishError({ platform, reason: "rejected", message: e.message })),
      ),
    ),
  )
