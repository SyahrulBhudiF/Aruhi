import { Data, Effect } from "effect"
import * as HttpClient from "effect/http/HttpClient"

export class DownloadError extends Data.TaggedError("DownloadError")<{
  readonly message: string
}> {}

/** Discord attachment links expire, so the bytes are fetched right when publishing starts. */
export const download = Effect.fn("download")(function* (url: string) {
  const client = yield* HttpClient.HttpClient
  const response = yield* client
    .get(url)
    .pipe(Effect.mapError((e) => new DownloadError({ message: e.message })))
  if (response.status !== 200)
    return yield* new DownloadError({
      message: `Discord returned ${response.status}. The draft may be too old, run /post again.`,
    })
  const bytes = new Uint8Array(
    yield* response.arrayBuffer.pipe(
      Effect.mapError((e) => new DownloadError({ message: e.message })),
    ),
  )
  const contentType = (response.headers["content-type"] ?? "").split(";")[0] ?? ""

  return { bytes, contentType }
})
