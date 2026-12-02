import { Context, Effect, Layer, Schema } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import { PublishError } from "./errors.ts"
import type { Platform } from "./post.ts"

const reasonForStatus = (status: number): PublishError["reason"] =>
  status === 401 || status === 403 ? "auth" : status === 429 ? "rate_limit" : "rejected"

export interface PlatformClientService {
  readonly execute: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, PublishError>
  readonly json: <S extends Schema.Constraint>(
    request: HttpClientRequest.HttpClientRequest,
    schema: S,
  ) => Effect.Effect<S["Type"], PublishError, S["DecodingServices"]>
}

/**
 * A platform-labelled HTTP client. Non-2xx responses and transport failures become
 * `PublishError`s with the platform's name, and JSON bodies are schema-decoded instead
 * of coming back as `any`.
 */
export class PlatformClient extends Context.Service<PlatformClient, PlatformClientService>()(
  "cm/PlatformClient",
) {
  static readonly layer = (platform: Platform) =>
    Layer.effect(
      PlatformClient,
      Effect.gen(function* () {
        const client = (yield* HttpClient.HttpClient).pipe(
          HttpClient.retryTransient({ times: 2 }),
        )

        const execute = Effect.fn("PlatformClient.execute")(function* (
          request: HttpClientRequest.HttpClientRequest,
        ) {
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

        const json = <S extends Schema.Constraint>(
          request: HttpClientRequest.HttpClientRequest,
          schema: S,
        ) =>
          execute(request).pipe(
            Effect.flatMap((response) =>
              response.json.pipe(
                Effect.mapError(
                  (e) => new PublishError({ platform, reason: "rejected", message: e.message }),
                ),
                Effect.flatMap((body) =>
                  Schema.decodeUnknownEffect(schema)(body).pipe(
                    Effect.mapError(
                      (e) =>
                        new PublishError({ platform, reason: "rejected", message: e.message }),
                    ),
                  ),
                ),
              ),
            ),
            Effect.withSpan("PlatformClient.json"),
          )

        return PlatformClient.of({ execute, json })
      }),
    )
}
