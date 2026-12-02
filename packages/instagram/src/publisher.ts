import { Effect, Redacted } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Req from "effect/http/HttpClientRequest"
import { PublishError, type Post, type Published, type Publisher } from "@cm/core"
import { json } from "@cm/core/http"

export interface InstagramConfig {
  readonly accessToken: Redacted.Redacted
  readonly apiVersion: string
  /** How long to wait between checks while Instagram processes the image. */
  readonly pollInterval?: Effect.Effect<void>
}

const HOST = "https://graph.facebook.com"
const MAX_POLLS = 10

const fail = (reason: PublishError["reason"], message: string) =>
  new PublishError({ platform: "instagram", reason, message })

/** Resolves the professional account behind a token — also proves the token still works. */
export const whoAmI = (accessToken: Redacted.Redacted, apiVersion: string) =>
  Effect.gen(function* () {
    // Unified Login tokens are business integration system-user tokens: `/me` is the
    // system user, so the Instagram account is the one shared with the app.
    const accounts = yield* json(
      "instagram",
      Req.get(`${HOST}/${apiVersion}/me/assigned_instagram_accounts`).pipe(
        Req.setUrlParams({ fields: "id,username", access_token: Redacted.value(accessToken) }),
      ),
    )
    const first = Array.isArray(accounts.data) ? accounts.data[0] : undefined
    if (!first)
      return yield* fail(
        "auth",
        "No Instagram account is shared with this token. Add the account to the app's business portfolio and generate a new token.",
      )
    return { id: String(first.id), username: String(first.username ?? "") }
  })

export const makeInstagram = (
  config: InstagramConfig,
): Effect.Effect<Publisher, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const token = Redacted.value(config.accessToken)
    const wait = config.pollInterval ?? Effect.sleep("2 seconds")
    const base = `${HOST}/${config.apiVersion}`

    const publish = (post: Post): Effect.Effect<Published, PublishError> =>
      Effect.gen(function* () {
        const me = yield* whoAmI(config.accessToken, config.apiVersion)
        const igUser = me.id

        // 1. Container: Instagram downloads the JPEG from our public URL.
        const container = yield* json(
          "instagram",
          Req.post(`${base}/${igUser}/media`).pipe(
            Req.setUrlParams({
              image_url: post.image.url,
              caption: post.text,
              access_token: token,
            }),
          ),
        )
        const containerId = String(container.id)

        // 2. Wait until the container is processed.
        for (let i = 0; ; i++) {
          const status = yield* json(
            "instagram",
            Req.get(`${base}/${containerId}`).pipe(
              Req.setUrlParams({ fields: "status_code", access_token: token }),
            ),
          )
          if (status.status_code === "FINISHED") break
          if (status.status_code === "ERROR" || status.status_code === "EXPIRED")
            return yield* fail("rejected", `Image processing ${status.status_code}`)
          if (i >= MAX_POLLS) return yield* fail("network", "Image processing timed out")
          yield* wait
        }

        // 3. Publish.
        const published = yield* json(
          "instagram",
          Req.post(`${base}/${igUser}/media_publish`).pipe(
            Req.setUrlParams({ creation_id: containerId, access_token: token }),
          ),
        )
        const permalink = yield* json(
          "instagram",
          Req.get(`${base}/${published.id}`).pipe(
            Req.setUrlParams({ fields: "permalink", access_token: token }),
          ),
        ).pipe(Effect.orElseSucceed(() => ({ permalink: undefined })))
        return { platform: "instagram", url: permalink.permalink as string | undefined } satisfies Published
      }).pipe(Effect.provideService(HttpClient.HttpClient, client))

    return { platform: "instagram", publish } satisfies Publisher
  })
