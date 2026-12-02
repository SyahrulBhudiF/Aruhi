import { Context, Effect, Layer, Redacted, Schema } from "effect"
import * as Req from "effect/http/HttpClientRequest"
import { PublishError, type Post, type Published } from "@cm/core"
import { PlatformClient } from "@cm/core/http"

export interface InstagramConfig {
  readonly accessToken: Redacted.Redacted
  readonly apiVersion: string
  /** How long to wait between checks while Instagram processes the image. */
  readonly pollInterval?: Effect.Effect<void>
}

const HOST = "https://graph.facebook.com"
const MAX_POLLS = 10

const Accounts = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      username: Schema.optional(Schema.String),
    }),
  ),
})

const Container = Schema.Struct({ id: Schema.String })
const ContainerStatus = Schema.Struct({ status_code: Schema.String })
const PublishedMedia = Schema.Struct({ id: Schema.String })
const MediaPermalink = Schema.Struct({ permalink: Schema.optional(Schema.String) })

export interface InstagramAccount {
  readonly id: string
  readonly username: string
}

export interface InstagramService {
  readonly whoAmI: () => Effect.Effect<InstagramAccount, PublishError>
  readonly publish: (post: Post) => Effect.Effect<Published, PublishError>
}

export class Instagram extends Context.Service<Instagram, InstagramService>()(
  "cm/instagram/Instagram",
) {
  static readonly layer = (config: InstagramConfig) =>
    Layer.effect(
      Instagram,
      Effect.gen(function* () {
        const http = yield* PlatformClient.pipe(Effect.provide(PlatformClient.layer("instagram")))
        const token = Redacted.value(config.accessToken)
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
          return { id: String(first.id), username: String(first.username ?? "") }
        })

        const publish = Effect.fn("Instagram.publish")(function* (post: Post) {
          const me = yield* whoAmI()
          const igUser = me.id

          // 1. Container: Instagram downloads the JPEG from our public URL.
          const container = yield* http.json(
            Req.post(`${base}/${igUser}/media`).pipe(
              Req.setUrlParams({
                image_url: post.image.url,
                caption: post.text,
                access_token: token,
              }),
            ),
            Container,
          )

          // 2. Wait until the container is processed.
          for (let i = 0; ; i++) {
            const status = yield* http.json(
              Req.get(`${base}/${container.id}`).pipe(
                Req.setUrlParams({ fields: "status_code", access_token: token }),
              ),
              ContainerStatus,
            )
            if (status.status_code === "FINISHED") break
            if (status.status_code === "ERROR" || status.status_code === "EXPIRED")
              return yield* new PublishError({
                platform: "instagram",
                reason: "rejected",
                message: `Image processing ${status.status_code}`,
              })
            if (i >= MAX_POLLS)
              return yield* new PublishError({
                platform: "instagram",
                reason: "network",
                message: "Image processing timed out",
              })
            yield* wait
          }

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
          return { platform: "instagram", url: permalink.permalink } satisfies Published
        })

        return Instagram.of({ whoAmI, publish })
      }),
    )
}
