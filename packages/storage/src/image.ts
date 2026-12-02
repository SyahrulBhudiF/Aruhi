import { Data, Effect } from "effect"
import type { Image } from "@cm/core"

export interface StorageEnv {
  readonly BUCKET: R2Bucket
  readonly IMAGES: ImagesBinding
  /** Public base URL of the bucket (r2.dev subdomain or custom domain), no trailing slash. */
  readonly R2_PUBLIC_URL: string
}

export class ImageError extends Data.TaggedError("ImageError")<{ readonly message: string }> {}

const attempt = <A>(message: string, f: () => Promise<A>) =>
  Effect.tryPromise({
    try: f,
    catch: (e) =>
      new ImageError({ message: `${message}: ${e instanceof Error ? e.message : String(e)}` }),
  })

export interface HostedImage {
  readonly image: Image
  readonly key: string
}

/**
 * Turns the uploaded file into a JPEG on a public URL.
 * Instagram only accepts JPEG, and it downloads the image from a URL instead of taking bytes.
 */
export const hostImage = Effect.fn("hostImage")(function* (
  env: StorageEnv,
  bytes: Uint8Array,
  contentType: string,
): Effect.fn.Return<HostedImage, ImageError> {
  let jpeg = bytes
  if (contentType !== "image/jpeg") {
    jpeg = yield* attempt("Could not convert the image to JPEG", async () => {
      const body = new Response(bytes.slice()).body
      if (!body) throw new Error("The uploaded file has no body")
      const out = await env.IMAGES.input(body).output({
        format: "image/jpeg",
        quality: 90,
      })

      return new Uint8Array(await out.response().arrayBuffer())
    })
  }

  const key = `${crypto.randomUUID()}.jpg`
  yield* attempt("Could not store the image", () =>
    env.BUCKET.put(key, jpeg, { httpMetadata: { contentType: "image/jpeg" } }),
  )

  return { image: { bytes: jpeg, url: `${env.R2_PUBLIC_URL}/${key}` }, key }
})

/** Removes a post image once every platform has fetched it. */
export const deleteImage = (env: StorageEnv, key: string): Effect.Effect<void, ImageError> =>
  attempt("Could not delete the image", () => env.BUCKET.delete(key))
