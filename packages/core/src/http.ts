import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import type * as Headers from "effect/http/Headers"
import * as HttpClient from "effect/http/HttpClient"
import type { HttpClientError } from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { PublishError } from "./errors.ts"
import type { Platform } from "./post.ts"

const MAX_JSON_BYTES = 256 * 1024

const reasonForStatus = (status: number): PublishError["reason"] =>
  status === 401 || status === 403
    ? "auth"
    : status === 429
      ? "rate_limit"
      : status >= 500
        ? "network"
        : "rejected"

export interface PlatformClientService {
  /** Times out waiting for a response; the caller owns its body. Prefer `json` or `headers`. */
  readonly execute: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, PublishError>
  /** Reads headers and releases the response without consuming its body. */
  readonly headers: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<Headers.Headers, PublishError>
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
  "aruhi/PlatformClient",
) {
  static readonly layer = (platform: Platform) => {
    const send = <R>(
      client: HttpClient.HttpClient.With<HttpClientError, R>,
      request: HttpClientRequest.HttpClientRequest,
    ) => {
      const transport =
        request.method === "GET" || request.method === "HEAD"
          ? client.pipe(HttpClient.retryTransient({ retryOn: "errors-only", times: 2 }))
          : client

      return transport.execute(request).pipe(
        // The production Fetch client follows redirects unless told otherwise. URL queries
        // can also contain signed URLs and user content, not just known credential fields.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.mapError((error) => {
          if (error.reason._tag === "StatusCodeError") {
            const { status } = error.reason.response

            return new PublishError({
              platform,
              reason: reasonForStatus(status),
              message: `Provider returned HTTP ${status}`,
            })
          }

          return new PublishError({
            platform,
            reason: "network",
            message: "Could not complete the provider request",
          })
        }),
      )
    }

    const bounded = <A, R>(effect: Effect.Effect<A, PublishError, R>) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(
              new PublishError({
                platform,
                reason: "network",
                message: "Provider request timed out",
              }),
            ),
        }),
      )

    return Layer.effect(
      PlatformClient,
      Effect.gen(function* () {
        const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
        const scopedClient = client.pipe(HttpClient.withScope)

        const execute = (request: HttpClientRequest.HttpClientRequest) =>
          bounded(send(client, request))

        const headers = (request: HttpClientRequest.HttpClientRequest) =>
          send(scopedClient, request).pipe(
            Effect.map((response) => response.headers),
            Effect.scoped,
            bounded,
          )

        const json = <S extends Schema.Constraint>(
          request: HttpClientRequest.HttpClientRequest,
          schema: S,
        ) =>
          Effect.gen(function* () {
            const response = yield* send(scopedClient, request)
            const invalidResponse = new PublishError({
              platform,
              reason: "rejected",
              message: "Provider returned an invalid response",
            })
            const stream: Stream.Stream<Uint8Array, HttpClientError | PublishError> = Option.match(
              HttpClientResponse.toWeb(response),
              {
                onNone: () => response.stream,
                onSome: ({ body }) =>
                  body === null
                    ? Stream.empty
                    : Stream.fromReadableStream({
                        evaluate: () => body,
                        onError: () => invalidResponse,
                        // The request's scope aborts Fetch. Do not wait on stream cancellation.
                        releaseLockOnEnd: true,
                      }),
              },
            )
            let bytes = 0
            return yield* stream.pipe(
              Stream.mapEffect((chunk) => {
                bytes += chunk.byteLength
                return bytes <= MAX_JSON_BYTES
                  ? Effect.succeed(chunk)
                  : Effect.fail(invalidResponse)
              }),
              Stream.decodeText(),
              Stream.mkString,
              Effect.map((text) => (text === "" ? "null" : text)),
              Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(schema))),
              Effect.mapError(() => invalidResponse),
            )
          }).pipe(Effect.scoped, bounded, Effect.withSpan("PlatformClient.json"))

        return PlatformClient.of({ execute, headers, json })
      }),
    )
  }
}
