import { Effect, Redacted } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Req from "effect/http/HttpClientRequest"
import { PublishError, type Post, type Published, type Publisher } from "@cm/core"
import { execute, json } from "@cm/core/http"
import { escapeLittleText } from "./escape.ts"

export interface LinkedInConfig {
  readonly accessToken: Redacted.Redacted
  /** `YYYYMM`. LinkedIn sunsets each version after about a year, so keep it in config. */
  readonly apiVersion: string
}

const API = "https://api.linkedin.com"

/** Resolves the member behind a token — also proves the token still works. */
export const whoAmI = (accessToken: Redacted.Redacted) =>
  json(
    "linkedin",
    Req.get(`${API}/v2/userinfo`).pipe(Req.bearerToken(Redacted.value(accessToken))),
  )

export const makeLinkedIn = (
  config: LinkedInConfig,
): Effect.Effect<Publisher, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const rest = (req: Req.HttpClientRequest) =>
      req.pipe(
        Req.bearerToken(Redacted.value(config.accessToken)),
        Req.setHeaders({
          "Linkedin-Version": config.apiVersion,
          "X-Restli-Protocol-Version": "2.0.0",
        }),
      )

    const bodyJson = (req: Req.HttpClientRequest, body: unknown) =>
      Req.bodyJson(req, body).pipe(
        Effect.mapError(
          (e) => new PublishError({ platform: "linkedin", reason: "rejected", message: e.message }),
        ),
      )

    const publish = (post: Post): Effect.Effect<Published, PublishError> =>
      Effect.gen(function* () {
          // 1. Who am I? (needs the `openid profile` scopes)
          const me = yield* whoAmI(config.accessToken)
          const owner = `urn:li:person:${me.sub}`

          // 2. Reserve an upload slot, then PUT the bytes to it.
          const init = yield* json(
            "linkedin",
            yield* bodyJson(
              rest(Req.post(`${API}/rest/images?action=initializeUpload`)),
              { initializeUploadRequest: { owner } },
            ),
          )
          const { uploadUrl, image } = init.value as { uploadUrl: string; image: string }
          yield* execute(
            "linkedin",
            Req.put(uploadUrl).pipe(
              Req.bearerToken(Redacted.value(config.accessToken)),
              Req.bodyUint8Array(post.image.bytes, "application/octet-stream"),
            ),
          )

          // 3. Create the post. The new post's URN comes back in a header.
          const created = yield* execute(
            "linkedin",
            yield* bodyJson(rest(Req.post(`${API}/rest/posts`)), {
              author: owner,
              commentary: escapeLittleText(post.text),
              visibility: "PUBLIC",
              distribution: {
                feedDistribution: "MAIN_FEED",
                targetEntities: [],
                thirdPartyDistributionChannels: [],
              },
              content: { media: { id: image } },
              lifecycleState: "PUBLISHED",
              isReshareDisabledByAuthor: false,
            }),
          )
          const urn = created.headers["x-restli-id"]
          return {
            platform: "linkedin",
            url: urn ? `https://www.linkedin.com/feed/update/${urn}` : undefined,
          } satisfies Published
        }).pipe(Effect.provideService(HttpClient.HttpClient, client))

    return { platform: "linkedin", publish } satisfies Publisher
  })
