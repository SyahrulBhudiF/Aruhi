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
const ArticleUrl = Schema.URLFromString.check(
  Schema.makeFilter(
    (url) =>
      (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password,
  ),
)
const decodeArticleUrl = Schema.decodeUnknownOption(ArticleUrl)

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
          if (post.link && post.images.length > 0)
            return yield* new PublishError({
              platform: "linkedin",
              reason: "rejected",
              message: "A LinkedIn post cannot include both a link and images",
            })
          if (post.link && decodeArticleUrl(post.link.url)._tag === "None")
            return yield* new PublishError({
              platform: "linkedin",
              reason: "rejected",
              message: "The link must be an http(s) URL",
            })
          if (post.link && (!post.link.title.trim() || post.link.title.length >= 400))
            return yield* new PublishError({
              platform: "linkedin",
              reason: "rejected",
              message: "The link title must be between 1 and 399 characters",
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
          const images: ReadonlyArray<{ readonly id: string; readonly altText?: string }> =
            post.link ? [] : yield* Effect.forEach(post.images, upload, { concurrency: 4 })

          // 3. Create the post. Text-only omits content; a link uses `article`; images use
          // `media` for one and `multiImage` for several.
          const media = (image: (typeof images)[number]) => ({
            id: image.id,
            ...(image.altText ? { altText: image.altText } : {}),
          })
          const content = post.link
            ? {
                article: {
                  source: post.link.url,
                  title: post.link.title,
                  ...(post.link.description ? { description: post.link.description } : {}),
                },
              }
            : images.length === 1
              ? { media: media(images[0]!) }
              : images.length > 1
                ? { multiImage: { images: images.map(media) } }
                : undefined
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
              ...(content ? { content } : {}),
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
