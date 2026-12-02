import { Effect, Fiber, Option, Redacted } from "effect"
import * as TestClock from "effect/testing/TestClock"
import * as UrlParams from "effect/http/UrlParams"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { expect, it } from "vitest"
import { Instagram } from "./publisher.ts"

const param = (p: UrlParams.UrlParams, k: string) => Option.getOrNull(UrlParams.getFirst(p, k))

const TOKEN = "secret-instagram-token"

const run = (
  statusCodes: string[],
  {
    imageUrl = "https://img/x.jpg",
    hosted = true,
    permalink = "https://instagram.com/p/abc",
    containerId = "101",
    pollInterval = Effect.void as Effect.Effect<void>,
  } = {},
) => {
  const calls: string[] = []
  let polls = 0
  const fake = HttpClient.make((request, u) => {
    calls.push(`${request.method} ${u.pathname}`)
    expect(u.searchParams.get("access_token")).toBe(TOKEN)
    expect(JSON.stringify(request)).not.toContain(TOKEN)
    const reply = (data: unknown, status = 200) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(data), { status })),
      )
    if (u.pathname.endsWith("/me/assigned_instagram_accounts"))
      return reply({ data: [{ id: "42", username: "test" }] })
    if (u.pathname.endsWith("/42/media")) {
      expect(param(request.urlParams, "image_url")).toBe(imageUrl)
      expect(param(request.urlParams, "caption")).toBe("hi & bye #tag")

      return reply({ id: containerId })
    }

    if (u.pathname.endsWith("/101")) return reply({ status_code: statusCodes[polls++] })
    if (u.pathname.endsWith("/media_publish")) return reply({ id: "201" })

    return reply({ permalink })
  })
  const program = Effect.gen(function* () {
    const instagram = yield* Instagram

    return yield* instagram.publish({
      text: "hi & bye #tag",
      image: { bytes: new Uint8Array(), url: hosted ? imageUrl : undefined },
    })
  }).pipe(
    Effect.provide(
      Instagram.layer({
        accessToken: Redacted.make(TOKEN),
        apiVersion: "v27.0",
        pollInterval,
      }),
    ),
    Effect.provideService(HttpClient.HttpClient, fake),
  )

  return { program, calls }
}

it("waits for the container, then publishes", async () => {
  const { program, calls } = run(["IN_PROGRESS", "IN_PROGRESS", "FINISHED"])
  const result = await Effect.runPromise(program)
  expect(result.url).toBe("https://instagram.com/p/abc")
  expect(calls.filter((c) => c.endsWith("/101"))).toHaveLength(3)
  expect(calls.at(-2)).toBe("POST /v27.0/42/media_publish")
})

it("does not publish when processing fails", async () => {
  const { program, calls } = run(["ERROR"])
  const exit = await Effect.runPromise(Effect.flip(program))
  expect(exit.reason).toBe("rejected")
  expect(calls.some((c) => c.endsWith("media_publish"))).toBe(false)
})

it("times out the full polling phase, including waits", async () => {
  const { program, calls } = run(["IN_PROGRESS"], { pollInterval: Effect.never })
  const failure = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.flip(program))
      yield* TestClock.adjust("25 seconds")
      return yield* Fiber.join(fiber)
    }).pipe(Effect.provide(TestClock.layer())),
  )

  expect(failure).toMatchObject({ reason: "network", message: "Image processing timed out" })
  expect(calls.at(-1)).toBe("GET /v27.0/101")
})

it("fails without HTTP calls when the image is not hosted", async () => {
  const { program, calls } = run([], { hosted: false })
  const failure = await Effect.runPromise(Effect.flip(program))
  expect(failure).toMatchObject({
    reason: "rejected",
    message: "Instagram publishing requires a hosted image",
  })
  expect(calls).toEqual([])
})

it("rejects a provider ID that is not safe for a Graph URL path", async () => {
  const { program, calls } = run([], { containerId: "../../other?private=value" })
  const failure = await Effect.runPromise(Effect.flip(program))
  expect(failure).toMatchObject({
    reason: "rejected",
    message: "Provider returned an invalid response",
  })
  expect(calls.at(-1)).toBe("POST /v27.0/42/media")
})

it("does not forward an untrusted permalink after successfully publishing", async () => {
  const { program } = run(["FINISHED"], { permalink: "https://instagram.com.example.test/p/abc" })
  await expect(Effect.runPromise(program)).resolves.toEqual({
    platform: "instagram",
    url: undefined,
  })
})
