import { Effect, Stream } from "effect"
import { expect, it, vi } from "vitest"
import {
  hostImage,
  MAX_IMAGE_BYTES,
  prepareImage,
  readImageBytes,
  type StorageEnv,
} from "./image.ts"

it("bounds the actual stream size across chunks, including the exact limit", async () => {
  const prefix = new Uint8Array(MAX_IMAGE_BYTES - 1)
  prefix[0] = 123
  const accepted = await Effect.runPromise(readImageBytes(Stream.make(prefix, Uint8Array.of(42))))
  expect([accepted.length, accepted[0], accepted.at(-1)]).toEqual([MAX_IMAGE_BYTES, 123, 42])
  await expect(
    Effect.runPromise(readImageBytes(Stream.make(prefix, Uint8Array.of(42, 43)))),
  ).rejects.toMatchObject({ _tag: "ImageError" })
})

it("rejects oversized image dimensions before conversion", async () => {
  const input = vi.fn()
  const env = {
    IMAGES: { input, info: async () => ({ format: "image/png", width: 100, height: 4097 }) },
  } as unknown as StorageEnv
  await expect(Effect.runPromise(prepareImage(env, Uint8Array.of(1, 2, 3)))).rejects.toMatchObject({
    _tag: "ImageError",
    message: expect.stringContaining("4096"),
  })
  expect(input).not.toHaveBeenCalled()
})

it("removes the same hosted R2 object when a downstream operation fails", async () => {
  const objects = new Map<string, Uint8Array>()
  const env = {
    BUCKET: {
      put: async (key: string, bytes: Uint8Array) => {
        objects.set(key, bytes)
      },
      delete: async (key: string) => {
        objects.delete(key)
      },
    },
    R2_PUBLIC_URL: "https://images.example.test",
  } as unknown as StorageEnv
  await expect(
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const image = yield* hostImage(env, Uint8Array.of(1, 2, 3))
          expect(objects.get(new URL(image.url).pathname.slice(1))).toEqual(Uint8Array.of(1, 2, 3))
          return yield* Effect.fail(new Error("publisher failed"))
        }),
      ),
    ),
  ).rejects.toThrow("publisher failed")
  expect(objects.size).toBe(0)
})
