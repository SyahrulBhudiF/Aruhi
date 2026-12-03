import { Effect, Result } from "effect"
import { expect, it } from "vitest"
import { PublishError, publishAll, describeResult, type Publisher } from "./index.ts"

const post = { text: "hi", images: [{ bytes: new Uint8Array(), url: "https://x/y.jpg" }] }

const ok: Publisher = {
  platform: "linkedin",
  publish: () => Effect.succeed({ platform: "linkedin", url: "https://li/1" }),
}
const bad: Publisher = {
  platform: "instagram",
  publish: () =>
    Effect.fail(
      new PublishError({ platform: "instagram", reason: "auth", message: "token expired" }),
    ),
}

it("one platform failing does not block the other", async () => {
  const results = await Effect.runPromise(publishAll([ok, bad], post))
  expect(Result.isSuccess(results[0]!)).toBe(true)
  expect(Result.isFailure(results[1]!)).toBe(true)
  expect(describeResult([ok, bad], results)).toBe(
    "✅ **linkedin** — https://li/1\n❌ **instagram** (auth) — token expired",
  )
})
