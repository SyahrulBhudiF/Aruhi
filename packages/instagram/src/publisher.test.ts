import { Effect, Option, Redacted } from "effect"
import * as UrlParams from "effect/http/UrlParams"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { expect, it } from "vitest"
import { Instagram } from "./publisher.ts"

const param = (p: UrlParams.UrlParams, k: string) => Option.getOrNull(UrlParams.getFirst(p, k))

const run = (statusCodes: string[]) => {
  const calls: string[] = []
  let polls = 0
  const fake = HttpClient.make((request) => {
    const u = new URL(request.url)
    calls.push(`${request.method} ${u.pathname}`)
    const reply = (data: unknown, status = 200) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(data), { status })),
      )
    if (u.pathname.endsWith("/me/assigned_instagram_accounts"))
      return reply({ data: [{ id: "42", username: "test" }] })
    if (u.pathname.endsWith("/42/media")) {
      expect(param(request.urlParams, "image_url")).toBe("https://img/x.jpg")
      expect(param(request.urlParams, "caption")).toBe("hi & bye #tag")

      return reply({ id: "c1" })
    }

    if (u.pathname.endsWith("/c1")) return reply({ status_code: statusCodes[polls++] })
    if (u.pathname.endsWith("/media_publish")) return reply({ id: "m1" })

    return reply({ permalink: "https://instagram.com/p/abc" })
  })
  const program = Effect.gen(function* () {
    const instagram = yield* Instagram

    return yield* instagram.publish({
      text: "hi & bye #tag",
      image: { bytes: new Uint8Array(), url: "https://img/x.jpg" },
    })
  }).pipe(
    Effect.provide(
      Instagram.layer({
        accessToken: Redacted.make("t"),
        apiVersion: "v27.0",
        pollInterval: Effect.void,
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
  expect(calls.filter((c) => c.endsWith("/c1"))).toHaveLength(3)
  expect(calls.at(-2)).toBe("POST /v27.0/42/media_publish")
})

it("does not publish when processing fails", async () => {
  const { program, calls } = run(["ERROR"])
  const exit = await Effect.runPromise(Effect.flip(program))
  expect(exit.reason).toBe("rejected")
  expect(calls.some((c) => c.endsWith("media_publish"))).toBe(false)
})
