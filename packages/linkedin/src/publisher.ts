import { Context, Effect, Layer, type Redacted, Schema } from "effect"
import * as Req from "effect/http/HttpClientRequest"
import {
  PublishError,
  type Image,
  type Post,
  type Published,
  type PublisherService,
} from "@cm/core"
import { PlatformClient } from "@cm/core/http"
import { escapeLittleText } from "./escape.ts"

export interface LinkedInConfig {
  readonly accessToken: Redacted.Redacted
  /** `YYYYMM`. LinkedIn sunsets each version after about a year, so keep it in config. */
  readonly apiVersion: string
}

const API = "https://api.linkedin.com"
const PostUrn = Schema.String.check(Schema.isPattern(/^urn:li:(?:share|ugcPost):[0-9]+$/))

const UserInfo = Schema.Struct({
  sub: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)),
  name: Schema.optional(Schema.String),
})

// The LinkedIn Images API documents bearer-authenticated uploads to this endpoint.
// https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
const UploadUrl = Schema.URLFromString.check(
  Schema.makeFilter(
    (url) =>
      url.origin === "https://www.linkedin.com" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname.startsWith("/dms-uploads/"),
  ),
)

const InitializeUpload = Schema.Struct({
  value: Schema.Struct({
    uploadUrl: UploadUrl,
    image: Schema.String.check(Schema.isPattern(/^urn:li:image:[A-Za-z0-9_-]+$/)),
  }),
})

const bodyJson = (req: Req.HttpClientRequest, body: unknown) =>
  Req.bodyJson(req, body).pipe(
    Effect.mapError(
      () =>
        new PublishError({
          platform: "linkedin",
          reason: "rejected",
          message: "Could not prepare the LinkedIn request",
        }),
    ),
  )

export class LinkedIn extends Context.Service<LinkedIn, PublisherService>()(
  "aruhi/linkedin/LinkedIn",
) {
  static readonly layer = (config: LinkedInConfig) =>
    Layer.effect(
      LinkedIn,
      Effect.gen(function* () {
        const http = yield* PlatformClient.pipe(Effect.provide(PlatformClient.layer("linkedin")))
        const token = config.accessToken

        const rest = (req: Req.HttpClientRequest) =>
          req.pipe(
            Req.bearerToken(token),
            Req.setHeaders({
              "Linkedin-Version": config.apiVersion,
              "X-Restli-Protocol-Version": "2.0.0",
            }),
          )

        /** Resolves the member behind the token — also proves the token still works. */
        const whoAmI = Effect.fn("LinkedIn.whoAmI")(function* () {
          const me = yield* http.json(
            Req.get(`${API}/v2/userinfo`).pipe(Req.bearerToken(token)),
            UserInfo,
          )

          return { id: me.sub, name: me.name ?? "" }
        })

        const publish = Effect.fn("LinkedIn.publish")(function* (post: Post) {
          if (post.images.length === 0)
            return yield* new PublishError({
              platform: "linkedin",
              reason: "rejected",
              message: "At least one image is required",
            })

          // 1. Who am I? (needs the `openid profile` scopes)
          const me = yield* whoAmI()
          const owner = `urn:li:person:${me.id}`

          // 2. Reserve an upload slot per image, then PUT the bytes.
          const upload = Effect.fnUntraced(function* (image: Image) {
            const init = yield* http.json(
              yield* bodyJson(rest(Req.post(`${API}/rest/images?action=initializeUpload`)), {
                initializeUploadRequest: { owner },
              }),
              InitializeUpload,
            )
            yield* http.headers(
              Req.put(init.value.uploadUrl.href).pipe(
                Req.bearerToken(token),
                Req.bodyUint8Array(image.bytes, "application/octet-stream"),
              ),
            )

            return {
              id: init.value.image,
              ...(image.altText ? { altText: image.altText } : {}),
            }
          })
          const images = yield* Effect.forEach(post.images, upload, { concurrency: 4 })

          // 3. Create the post. A single image uses `media`; two or more use `multiImage`.
          const media = (image: (typeof images)[number]) => ({
            id: image.id,
            ...(image.altText ? { altText: image.altText } : {}),
          })
          const content =
            images.length === 1
              ? { media: media(images[0]!) }
              : { multiImage: { images: images.map(media) } }
          const headers = yield* http.headers(
            yield* bodyJson(rest(Req.post(`${API}/rest/posts`)), {
              author: owner,
              commentary: escapeLittleText(post.text),
              visibility: "PUBLIC",
              distribution: {
                feedDistribution: "MAIN_FEED",
                targetEntities: [],
                thirdPartyDistributionChannels: [],
              },
              content,
              lifecycleState: "PUBLISHED",
              isReshareDisabledByAuthor: false,
            }),
          )
          const urn = headers["x-restli-id"]

          return {
            platform: "linkedin",
            url: Schema.is(PostUrn)(urn)
              ? `https://www.linkedin.com/feed/update/${urn}`
              : undefined,
          } satisfies Published
        })

        return LinkedIn.of({ whoAmI, publish })
      }),
    )
}
