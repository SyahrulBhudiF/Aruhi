import { Effect, Schema, Stream } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { IMAGE_TYPES, MAX_IMAGE_BYTES, readImageBytes } from "@cm/storage"

export class DownloadError extends Schema.TaggedError<DownloadError>()("DownloadError", {
  message: Schema.String,
}) {}

const ALLOWED_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"])

const attachmentUrl = Schema.decodeUnknownOption(
  Schema.URLFromString.check(
    Schema.makeFilter(
      (url) =>
        (url.origin === "https://cdn.discordapp.com" ||
          url.origin === "https://media.discordapp.net") &&
        !url.username &&
        !url.password &&
        /^\/(?:ephemeral-)?attachments\//.test(url.pathname),
    ),
  ),
)

/** Discord attachment links expire, so the bytes are fetched right when publishing starts. */
export const download = Effect.fn("download")(
  function* (url: string) {
    const source = attachmentUrl(url)
    if (source._tag === "None")
      return yield* new DownloadError({ message: "Invalid Discord attachment URL." })
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope)
    const response = yield* client
      .get(source.value)
      .pipe(
        Effect.mapError(
          () => new DownloadError({ message: "Could not download the Discord attachment." }),
        ),
      )
    if (response.status !== 200)
      return yield* new DownloadError({
        message: `Discord returned ${response.status}. The draft may be too old, run /post again.`,
      })
    // Discord's CDN may redirect between its own hosts; never follow a redirect elsewhere.
    if (!ALLOWED_HOSTS.has(new URL(response.url).hostname))
      return yield* new DownloadError({
        message: "The Discord attachment redirected somewhere unexpected.",
      })
    const contentType = (response.headers["content-type"] ?? "").split(";")[0] ?? ""
    if (!IMAGE_TYPES.includes(contentType))
      return yield* new DownloadError({
        message: "The Discord attachment was not an accepted image.",
      })
    if (Number(response.headers["content-length"]) > MAX_IMAGE_BYTES)
      return yield* new DownloadError({ message: "The image must be at most 8 MB." })

    return yield* readImageBytes(
      response.stream.pipe(
        // The URL contains Discord's signature, so never include the transport error in replies.
        Stream.mapError(
          () => new DownloadError({ message: "Could not read the Discord attachment." }),
        ),
      ),
    )
  },
  Effect.scoped,
  Effect.timeoutOrElse({
    duration: "7 seconds",
    orElse: () => new DownloadError({ message: "The Discord attachment download timed out." }),
  }),
  Effect.withTracerEnabled(false),
)
