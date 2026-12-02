import { Context, Effect, Layer, Redacted, Schema } from "effect"
import * as Req from "effect/http/HttpClientRequest"
import { PublishError, type Post, type Published } from "@cm/core"
import { PlatformClient } from "@cm/core/http"
import { escapeLittleText } from "./escape.ts"

export interface LinkedInConfig {
  readonly accessToken: Redacted.Redacted
  /** `YYYYMM`. LinkedIn sunsets each version after about a year, so keep it in config. */
  readonly apiVersion: string
}

const API = "https://api.linkedin.com"

const UserInfo = Schema.Struct({
  sub: Schema.String,
  name: Schema.optional(Schema.String),
})

const InitializeUpload = Schema.Struct({
  value: Schema.Struct({
    uploadUrl: Schema.String,
    image: Schema.String,
  }),
})

export interface LinkedInAccount {
  readonly sub: string
  readonly name: string
}

export interface LinkedInService {
  readonly whoAmI: () => Effect.Effect<LinkedInAccount, PublishError>
  readonly publish: (post: Post) => Effect.Effect<Published, PublishError>
}

export class LinkedIn extends Context.Service<LinkedIn, LinkedInService>()("cm/linkedin/LinkedIn") {
  static readonly layer = (config: LinkedInConfig) =>
    Layer.effect(
      LinkedIn,
      Effect.gen(function* () {
        const http = yield* PlatformClient.pipe(Effect.provide(PlatformClient.layer("linkedin")))
        const token = Redacted.value(config.accessToken)

        const rest = (req: Req.HttpClientRequest) =>
          req.pipe(
            Req.bearerToken(token),
            Req.setHeaders({
              "Linkedin-Version": config.apiVersion,
              "X-Restli-Protocol-Version": "2.0.0",
            }),
          )

        const bodyJson = (req: Req.HttpClientRequest, body: unknown) =>
          Req.bodyJson(req, body).pipe(
            Effect.mapError(
              (e) =>
                new PublishError({ platform: "linkedin", reason: "rejected", message: e.message }),
            ),
          )

        /** Resolves the member behind the token — also proves the token still works. */
        const whoAmI = Effect.fn("LinkedIn.whoAmI")(function* () {
          const me = yield* http.json(
            Req.get(`${API}/v2/userinfo`).pipe(Req.bearerToken(token)),
            UserInfo,
          )
          return { sub: me.sub, name: me.name ?? "" }
        })

        const publish = Effect.fn("LinkedIn.publish")(function* (post: Post) {
          // 1. Who am I? (needs the `openid profile` scopes)
          const me = yield* whoAmI()
          const owner = `urn:li:person:${me.sub}`

          // 2. Reserve an upload slot, then PUT the bytes to it.
          const init = yield* http.json(
            yield* bodyJson(rest(Req.post(`${API}/rest/images?action=initializeUpload`)), {
              initializeUploadRequest: { owner },
            }),
            InitializeUpload,
          )
          yield* http.execute(
            Req.put(init.value.uploadUrl).pipe(
              Req.bearerToken(token),
              Req.bodyUint8Array(post.image.bytes, "application/octet-stream"),
            ),
          )

          // 3. Create the post. The new post's URN comes back in a header.
          const created = yield* http.execute(
            yield* bodyJson(rest(Req.post(`${API}/rest/posts`)), {
              author: owner,
              commentary: escapeLittleText(post.text),
              visibility: "PUBLIC",
              distribution: {
                feedDistribution: "MAIN_FEED",
                targetEntities: [],
                thirdPartyDistributionChannels: [],
              },
              content: { media: { id: init.value.image } },
              lifecycleState: "PUBLISHED",
              isReshareDisabledByAuthor: false,
            }),
          )
          const urn = created.headers["x-restli-id"]
          return {
            platform: "linkedin",
            url: urn ? `https://www.linkedin.com/feed/update/${urn}` : undefined,
          } satisfies Published
        })

        return LinkedIn.of({ whoAmI, publish })
      }),
    )
}
