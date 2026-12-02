import { Effect, Redacted } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { expect, it } from "vitest"
import { escapeLittleText } from "./escape.ts"
import { LinkedIn } from "./publisher.ts"

it("escapes every little-text control character", () => {
  expect(escapeLittleText("a|b{c}d@e[f]g(h)i<j>k#l\\m*n_o~p")).toBe(
    "a\\|b\\{c\\}d\\@e\\[f\\]g\\(h\\)i\\<j\\>k\\#l\\\\m\\*n\\_o\\~p",
  )
  expect(escapeLittleText("plain text, 100%!")).toBe("plain text, 100%!")
})

it("uploads the image then creates the post", async () => {
  const calls: Array<{ method: string; url: string; body: string | undefined }> = []
  const fake = HttpClient.make((request) => {
    const body =
      request.body._tag === "Uint8Array"
        ? request.body.contentType === "application/json"
          ? new TextDecoder().decode(request.body.body)
          : "<bytes>"
        : undefined
    calls.push({ method: request.method, url: request.url, body })
    const reply = (status: number, data: unknown, headers: Record<string, string> = {}) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(data), { status, headers }),
        ),
      )
    if (request.url.endsWith("/v2/userinfo")) return reply(200, { sub: "abc" })
    if (request.url.includes("initializeUpload"))
      return reply(200, {
        value: { uploadUrl: "https://upload.example/u", image: "urn:li:image:1" },
      })
    if (request.url.startsWith("https://upload.example")) return reply(201, {})

    return reply(201, {}, { "x-restli-id": "urn:li:share:99" })
  })

  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const linkedin = yield* LinkedIn

      return yield* linkedin.publish({
        text: "hello_world",
        image: { bytes: new Uint8Array([1]), url: "u" },
      })
    }).pipe(
      Effect.provide(LinkedIn.layer({ accessToken: Redacted.make("t"), apiVersion: "202611" })),
      Effect.provideService(HttpClient.HttpClient, fake),
    ),
  )
  expect(result.url).toBe("https://www.linkedin.com/feed/update/urn:li:share:99")
  expect(calls.map((c) => c.method + " " + new URL(c.url).pathname)).toEqual([
    "GET /v2/userinfo",
    "POST /rest/images",
    "PUT /u",
    "POST /rest/posts",
  ])
  expect(calls[3]!.body).toContain("hello\\\\_world")
  expect(calls[3]!.body).toContain("urn:li:person:abc")
  expect(calls[3]!.body).toContain("urn:li:image:1")
})
