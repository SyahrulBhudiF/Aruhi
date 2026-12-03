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
    altText = undefined as string | undefined,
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
      expect(param(request.urlParams, "alt_text")).toBe(altText ?? null)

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
      images: [
        {
          bytes: new Uint8Array(),
          url: hosted ? imageUrl : undefined,
          ...(altText ? { altText } : {}),
        },
      ],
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

it("sends alt text when provided", async () => {
  const { program } = run(["FINISHED"], { altText: "A cat on a desk" })
  await Effect.runPromise(program)
})

it("creates child containers, waits for them, then publishes a carousel", async () => {
  const calls: string[] = []
  const mediaParams: UrlParams.UrlParams[] = []
  let child = 0
  const fake = HttpClient.make((request, u) => {
    calls.push(`${request.method} ${u.pathname}`)
    expect(u.searchParams.get("access_token")).toBe(TOKEN)
    const reply = (data: unknown) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(JSON.stringify(data))))
    if (u.pathname.endsWith("/me/assigned_instagram_accounts"))
      return reply({ data: [{ id: "42", username: "test" }] })
    if (u.pathname.endsWith("/42/media")) {
      mediaParams.push(request.urlParams)
      if (param(request.urlParams, "is_carousel_item") === "true") {
        child += 1
        return reply({ id: String(100 + child) })
      }
      return reply({ id: "201" })
    }
    if (u.pathname.endsWith("/101") || u.pathname.endsWith("/102"))
      return reply({ status_code: "FINISHED" })
    if (u.pathname.endsWith("/201")) return reply({ status_code: "FINISHED" })
    if (u.pathname.endsWith("/media_publish")) return reply({ id: "301" })
    return reply({ permalink: "https://instagram.com/p/carousel" })
  })
  const program = Effect.gen(function* () {
    const instagram = yield* Instagram

    return yield* instagram.publish({
      text: "carousel caption",
      images: [
        { bytes: new Uint8Array(), url: "https://img/1.jpg", altText: "First image" },
        { bytes: new Uint8Array(), url: "https://img/2.jpg", altText: "Second image" },
      ],
    })
  }).pipe(
    Effect.provide(
      Instagram.layer({
        accessToken: Redacted.make(TOKEN),
        apiVersion: "v27.0",
        pollInterval: Effect.void,
      }),
    ),
    Effect.provideService(HttpClient.HttpClient, fake),
  )

  const result = await Effect.runPromise(program)
  expect(result.url).toBe("https://instagram.com/p/carousel")
  const children = mediaParams.filter((params) => param(params, "is_carousel_item") === "true")
  expect(children).toHaveLength(2)
  expect(children.map((params) => param(params, "image_url")).toSorted()).toEqual([
    "https://img/1.jpg",
    "https://img/2.jpg",
  ])
  expect(
    Object.fromEntries(
      children.map((params) => [param(params, "image_url"), param(params, "alt_text")]),
    ),
  ).toEqual({
    "https://img/1.jpg": "First image",
    "https://img/2.jpg": "Second image",
  })
  const carousel = mediaParams.find((params) => param(params, "media_type") === "CAROUSEL")
  expect(param(carousel!, "children")).toBe("101,102")
  expect(param(carousel!, "caption")).toBe("carousel caption")
  expect(calls.at(-1)).toBe("GET /v27.0/301")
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
    message: "Instagram publishing requires hosted images",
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
