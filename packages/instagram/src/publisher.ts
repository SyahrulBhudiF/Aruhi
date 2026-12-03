import { Context, Duration, Effect, Layer, type Redacted, Schema } from "effect"
import * as Req from "effect/http/HttpClientRequest"
import { PublishError, type Post, type Published, type PublisherService } from "@cm/core"
import { PlatformClient } from "@cm/core/http"

export interface InstagramConfig {
  readonly accessToken: Redacted.Redacted
  readonly apiVersion: string
  /** How long to wait between checks while Instagram processes the image. */
  readonly pollInterval?: Effect.Effect<void>
}

const HOST = "https://graph.facebook.com"
const MAX_POLLS = 10
const GraphId = Schema.String.check(Schema.isPattern(/^[0-9]+$/))

const Accounts = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: GraphId,
      username: Schema.optional(Schema.String),
    }),
  ),
})

const Container = Schema.Struct({ id: GraphId })
const ContainerStatus = Schema.Struct({ status_code: Schema.String })
const PublishedMedia = Schema.Struct({ id: GraphId })
const MediaPermalink = Schema.Struct({
  permalink: Schema.optional(
    Schema.URLFromString.check(
      Schema.makeFilter(
        (url) =>
          (url.origin === "https://instagram.com" || url.origin === "https://www.instagram.com") &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          /^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname),
      ),
    ),
  ),
})

const processingTimeout = () =>
  new PublishError({
    platform: "instagram",
    reason: "network",
    message: "Image processing timed out",
  })

export class Instagram extends Context.Service<Instagram, PublisherService>()(
  "aruhi/instagram/Instagram",
) {
  static readonly layer = (config: InstagramConfig) =>
    Layer.effect(
      Instagram,
      Effect.gen(function* () {
        const http = yield* PlatformClient.pipe(Effect.provide(PlatformClient.layer("instagram")))
        const token = config.accessToken
        const wait = config.pollInterval ?? Effect.sleep("2 seconds")
        const base = `${HOST}/${config.apiVersion}`

        /** Resolves the account shared with the token — also proves the token still works. */
        const whoAmI = Effect.fn("Instagram.whoAmI")(function* () {
          const accounts = yield* http.json(
            Req.get(`${base}/me/assigned_instagram_accounts`).pipe(
              Req.setUrlParams({ fields: "id,username", access_token: token }),
            ),
            Accounts,
          )
          const first = accounts.data[0]
          if (!first)
            return yield* new PublishError({
              platform: "instagram",
              reason: "auth",
              message:
                "No Instagram account is shared with this token. Add the account to the app's business portfolio and generate a new token.",
            })

          return { id: first.id, name: first.username ?? "" }
        })

        const waitForContainer = Effect.fn("Instagram.waitForContainer")(function* (
          id: string,
          timeout: Duration.Input = "25 seconds",
        ) {
          const poll = Effect.gen(function* () {
            for (let i = 0; i < MAX_POLLS; i++) {
              const status = yield* http.json(
                Req.get(`${base}/${id}`).pipe(
                  Req.setUrlParams({ fields: "status_code", access_token: token }),
                ),
                ContainerStatus,
              )
              if (status.status_code === "FINISHED") return
              if (status.status_code === "ERROR" || status.status_code === "EXPIRED")
                return yield* new PublishError({
                  platform: "instagram",
                  reason: "rejected",
                  message: `Image processing ${status.status_code}`,
                })
              if (i + 1 < MAX_POLLS) yield* wait
            }
            return yield* processingTimeout()
          })

          return yield* poll.pipe(
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () => Effect.fail(processingTimeout()),
            }),
          )
        })

        const publish = Effect.fn("Instagram.publish")(function* (post: Post) {
          if (post.images.length === 0)
            return yield* new PublishError({
              platform: "instagram",
              reason: "rejected",
              message: "At least one image is required",
            })
          if (post.images.some((image) => !image.url))
            return yield* new PublishError({
              platform: "instagram",
              reason: "rejected",
              message: "Instagram publishing requires hosted images",
            })

          const me = yield* whoAmI()
          const igUser = me.id

          // 1. Create the container. One image uses a media container; several use a carousel.
          const container =
            post.images.length === 1
              ? yield* http.json(
                  Req.post(`${base}/${igUser}/media`).pipe(
                    Req.setUrlParams({
                      image_url: post.images[0]!.url!,
                      caption: post.text,
                      ...(post.images[0]!.altText ? { alt_text: post.images[0]!.altText } : {}),
                      access_token: token,
                    }),
                  ),
                  Container,
                )
              : yield* Effect.gen(function* () {
                  const children = yield* Effect.forEach(
                    post.images,
                    (image) =>
                      http.json(
                        Req.post(`${base}/${igUser}/media`).pipe(
                          Req.setUrlParams({
                            image_url: image.url!,
                            is_carousel_item: "true",
                            ...(image.altText ? { alt_text: image.altText } : {}),
                            access_token: token,
                          }),
                        ),
                        Container,
                      ),
                    { concurrency: 4 },
                  )
                  yield* Effect.forEach(
                    children,
                    (child) => waitForContainer(child.id, "12 seconds"),
                    { concurrency: 4 },
                  )

                  return yield* http.json(
                    Req.post(`${base}/${igUser}/media`).pipe(
                      Req.setUrlParams({
                        media_type: "CAROUSEL",
                        children: children.map((child) => child.id).join(","),
                        caption: post.text,
                        access_token: token,
                      }),
                    ),
                    Container,
                  )
                })

          // 2. Wait until the container is processed.
          yield* waitForContainer(
            container.id,
            post.images.length === 1 ? "25 seconds" : "12 seconds",
          )

          // 3. Publish.
          const published = yield* http.json(
            Req.post(`${base}/${igUser}/media_publish`).pipe(
              Req.setUrlParams({ creation_id: container.id, access_token: token }),
            ),
            PublishedMedia,
          )
          const permalink = yield* http
            .json(
              Req.get(`${base}/${published.id}`).pipe(
                Req.setUrlParams({ fields: "permalink", access_token: token }),
              ),
              MediaPermalink,
            )
            .pipe(Effect.orElseSucceed(() => ({ permalink: undefined })))

          return { platform: "instagram", url: permalink.permalink?.href } satisfies Published
        })

        return Instagram.of({ whoAmI, publish })
      }),
    )
}
