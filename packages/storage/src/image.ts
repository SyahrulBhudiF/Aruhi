import { Effect, Schema, Stream } from "effect"
import type { Image } from "@cm/core"

export interface StorageEnv {
  readonly BUCKET: R2Bucket
  readonly IMAGES: ImagesBinding
  /** Public base URL of the bucket (r2.dev subdomain or custom domain), no trailing slash. */
  readonly R2_PUBLIC_URL: string
}

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"]
const MAX_DIMENSION = 4096

export class ImageError extends Schema.TaggedError<ImageError>()("ImageError", {
  message: Schema.String,
}) {}

const attempt = <A>(message: string, f: () => Promise<A>) =>
  Effect.tryPromise({ try: f, catch: () => new ImageError({ message }) }).pipe(
    Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => new ImageError({ message }) }),
  )

export const readImageBytes = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) =>
  stream.pipe(
    Stream.runFoldEffect(
      () => ({ bytes: new Uint8Array(MAX_IMAGE_BYTES), size: 0 }),
      (image, chunk) => {
        if (image.size + chunk.byteLength > MAX_IMAGE_BYTES)
          return new ImageError({ message: "The image must be at most 8 MB." })
        image.bytes.set(chunk, image.size)
        image.size += chunk.byteLength
        return Effect.succeed(image)
      },
    ),
    Effect.map(({ bytes, size }) => bytes.subarray(0, size)),
  )

const imageStream = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })

/**
 * Verify the actual image before decoding. Normalize input to JPEG for both providers.
 */
export const prepareImage = Effect.fn("prepareImage")(function* (
  env: StorageEnv,
  bytes: Uint8Array,
) {
  const info = yield* attempt("Could not read the image.", () =>
    env.IMAGES.info(imageStream(bytes)),
  )
  if (!("width" in info) || !IMAGE_TYPES.includes(info.format))
    return yield* new ImageError({ message: "The image must be a JPEG, PNG or WebP file." })
  if (info.width > MAX_DIMENSION || info.height > MAX_DIMENSION)
    return yield* new ImageError({
      message: "The image must be at most 4096 pixels on either side.",
    })
  if (info.format === "image/jpeg") return bytes

  const converted = yield* attempt("Could not convert the image to JPEG.", () =>
    env.IMAGES.input(imageStream(bytes)).output({ format: "image/jpeg", quality: 90 }),
  )
  const body = converted.response().body
  if (!body) return yield* new ImageError({ message: "Could not convert the image to JPEG." })
  return yield* readImageBytes(
    Stream.fromReadableStream({
      evaluate: () => body,
      onError: () => new ImageError({ message: "Could not read the converted image." }),
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => new ImageError({ message: "Could not read the converted image." }),
    }),
  )
})

/** Publish a temporary copy for Instagram only. Scope it around all consumers. */
export const hostImage = Effect.fn("hostImage")(function* (env: StorageEnv, jpeg: Uint8Array) {
  const key = `${crypto.randomUUID()}.jpg`
  yield* Effect.acquireRelease(
    attempt("Could not store the image.", () =>
      env.BUCKET.put(key, jpeg, { httpMetadata: { contentType: "image/jpeg" } }),
    ),
    () =>
      attempt("Could not delete the image.", () => env.BUCKET.delete(key)).pipe(
        Effect.catch(() => Effect.logWarning("Could not remove a temporary publish image")),
      ),
  )

  return { bytes: jpeg, url: `${env.R2_PUBLIC_URL}/${key}` } satisfies Image
})
