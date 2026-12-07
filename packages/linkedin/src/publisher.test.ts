import { Effect, Redacted } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import type { Image, Post } from "@cm/core"
import { expect, it } from "vitest"
import { escapeLittleText } from "./escape.ts"
import { LinkedIn } from "./publisher.ts"

it("escapes every little-text control character", () => {
  expect(escapeLittleText("a|b{c}d@e[f]g(h)i<j>k#l\\m*n_o~p")).toBe(
    "a\\|b\\{c\\}d\\@e\\[f\\]g\\(h\\)i\\<j\\>k\\#l\\\\m\\*n\\_o\\~p",
  )
  expect(escapeLittleText("plain text, 100%!")).toBe("plain text, 100%!")
})

const UPLOAD_URL =
  "https://www.linkedin.com/dms-uploads/C4E10AQF/uploaded-image/0?ut=signed%20value"
const TOKEN = "secret-linkedin-token"

const DEFAULT_IMAGES: ReadonlyArray<Image> = [{ bytes: new Uint8Array([1]), url: undefined }]

const publishPost = (post: Post) =>
  Effect.gen(function* () {
    const linkedin = yield* LinkedIn

    return yield* linkedin.publish(post)
  }).pipe(
    Effect.provide(LinkedIn.layer({ accessToken: Redacted.make(TOKEN), apiVersion: "202611" })),
  )

const publish = publishPost({ text: "hello_world", images: DEFAULT_IMAGES })

const run = (
  uploadUrl = UPLOAD_URL,
  postId = "urn:li:share:99",
  post: Post = { text: "hello_world", images: DEFAULT_IMAGES },
) => {
  const calls: Array<{ method: string; url: string; body: string | undefined }> = []
  let uploads = 0
  const fake = HttpClient.make((request, url) => {
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`)
    const body =
      request.body._tag === "Uint8Array"
        ? request.body.contentType === "application/json"
          ? new TextDecoder().decode(request.body.body)
          : "<bytes>"
        : undefined
    calls.push({ method: request.method, url: url.href, body })
    const reply = (status: number, data: unknown, headers: Record<string, string> = {}) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(data), { status, headers }),
        ),
      )
    if (request.url.endsWith("/v2/userinfo")) return reply(200, { sub: "abc" })
    if (request.url.includes("initializeUpload")) {
      uploads += 1
      return reply(200, {
        value: { uploadUrl, image: `urn:li:image:${uploads}` },
      })
    }
    if (request.method === "PUT") return reply(201, {})

    return reply(201, {}, { "x-restli-id": postId })
  })

  return {
    calls,
    program: publishPost(post).pipe(Effect.provideService(HttpClient.HttpClient, fake)),
  }
}

it("uploads bytes without a hosted image, then creates the post", async () => {
  const { calls, program } = run()
  const result = await Effect.runPromise(program)
  expect(result.url).toBe("https://www.linkedin.com/feed/update/urn:li:share:99")
  expect(calls.map((c) => c.method + " " + new URL(c.url).pathname)).toEqual([
    "GET /v2/userinfo",
    "POST /rest/images",
    "PUT /dms-uploads/C4E10AQF/uploaded-image/0",
    "POST /rest/posts",
  ])
  expect(calls[2]).toMatchObject({ url: UPLOAD_URL, body: "<bytes>" })
  expect(calls[3]!.body).toContain("hello\\\\_world")
  expect(calls[3]!.body).toContain("urn:li:person:abc")
  expect(calls[3]!.body).toContain("urn:li:image:1")
  expect(calls[3]!.body).toContain('"media"')
})

it("includes alt text in the post body", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "hello_world",
    images: [{ bytes: new Uint8Array([1]), url: undefined, altText: "A cat on a desk" }],
  })
  await Effect.runPromise(program)
  expect(calls[3]!.body).toContain('"altText":"A cat on a desk"')
})

it("uploads every image and gives each one its own alt text", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "hello_world",
    images: [
      { bytes: new Uint8Array([1]), url: undefined, altText: "First image" },
      { bytes: new Uint8Array([2]), url: undefined, altText: "Second image" },
    ],
  })
  await Effect.runPromise(program)

  const post = calls.find((call) => call.url.endsWith("/rest/posts"))
  expect(calls.filter((call) => call.url.includes("initializeUpload"))).toHaveLength(2)
  expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2)
  expect(post?.body).toContain('"multiImage"')
  expect(post?.body).toContain("urn:li:image:1")
  expect(post?.body).toContain("urn:li:image:2")
  expect(post?.body).toContain('"altText":"First image"')
  expect(post?.body).toContain('"altText":"Second image"')
})

it("creates a text-only post without uploading media", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "Just text",
    images: [],
  })
  const result = await Effect.runPromise(program)
  expect(result.url).toBe("https://www.linkedin.com/feed/update/urn:li:share:99")
  expect(calls.map((c) => c.method + " " + new URL(c.url).pathname)).toEqual([
    "GET /v2/userinfo",
    "POST /rest/posts",
  ])
  expect(calls[1]!.body).toContain('"commentary":"Just text"')
  expect(calls[1]!.body).not.toContain('"content"')
})

it("creates an article post from a link preview", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "Read this",
    images: [],
    link: {
      url: "https://example.com/article",
      title: "An article",
      description: "A summary",
    },
  })
  await Effect.runPromise(program)
  expect(calls.map((c) => c.method + " " + new URL(c.url).pathname)).toEqual([
    "GET /v2/userinfo",
    "POST /rest/posts",
  ])
  const post = calls[1]!.body!
  expect(post).toContain('"article"')
  expect(post).toContain('"source":"https://example.com/article"')
  expect(post).toContain('"title":"An article"')
  expect(post).toContain('"description":"A summary"')
  expect(post).not.toContain('"media"')
})

it("omits an empty article description", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "No description",
    images: [],
    link: { url: "https://example.com/article", title: "An article", description: "" },
  })
  await Effect.runPromise(program)
  expect(calls[1]!.body).not.toContain('"description"')
})

it("rejects a link combined with images before calling LinkedIn", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "Both",
    images: DEFAULT_IMAGES,
    link: { url: "https://example.com/article", title: "An article" },
  })
  const failure = await Effect.runPromise(Effect.flip(program))
  expect(failure).toMatchObject({
    reason: "rejected",
    message: "A LinkedIn post cannot include both a link and images",
  })
  expect(calls).toHaveLength(0)
})

it("rejects an invalid link before calling LinkedIn", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "Bad link",
    images: [],
    link: { url: "javascript:alert(1)", title: "Bad" },
  })
  const failure = await Effect.runPromise(Effect.flip(program))
  expect(failure).toMatchObject({ reason: "rejected", message: "The link must be an http(s) URL" })
  expect(calls).toHaveLength(0)
})

it("rejects an empty article title before calling LinkedIn", async () => {
  const { calls, program } = run(UPLOAD_URL, "urn:li:share:99", {
    text: "No title",
    images: [],
    link: { url: "https://example.com/article", title: "  " },
  })
  const failure = await Effect.runPromise(Effect.flip(program))
  expect(failure).toMatchObject({
    reason: "rejected",
    message: "The link title must be between 1 and 399 characters",
  })
  expect(calls).toHaveLength(0)
})

it.each([
  "https://upload.example/u",
  "https://www.linkedin.com.attacker.test/dms-uploads/id",
  "https://www.linkedin.com@attacker.test/dms-uploads/id",
  "https://user@www.linkedin.com/dms-uploads/id",
  "http://www.linkedin.com/dms-uploads/id",
  "https://www.linkedin.com:444/dms-uploads/id",
  "https://www.linkedin.com/dms-uploads/../other",
  "/dms-uploads/id",
])("never sends a bearer or bytes to unapproved upload destination %s", async (uploadUrl) => {
  const { calls, program } = run(uploadUrl)
  const failure = await Effect.runPromise(Effect.flip(program))
  expect(failure).toMatchObject({
    reason: "rejected",
    message: "Provider returned an invalid response",
  })
  expect(calls.map(({ method }) => method)).toEqual(["GET", "POST"])
})

it("does not build a link from an unexpected post ID", async () => {
  const { program } = run(UPLOAD_URL, "urn:li:share:99?private=value")
  await expect(Effect.runPromise(program)).resolves.toEqual({
    platform: "linkedin",
    url: undefined,
  })
})

it("sets manual redirect policy for every credentialed Fetch request and rejects upload redirects", async () => {
  const methods: (string | undefined)[] = []
  const fakeFetch: typeof fetch = async (input, init) => {
    expect(init?.redirect).toBe("manual")
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`)
    methods.push(init?.method)
    const url = String(input)
    if (url.endsWith("/v2/userinfo")) return Response.json({ sub: "abc" })
    if (url.includes("initializeUpload"))
      return Response.json({ value: { uploadUrl: UPLOAD_URL, image: "urn:li:image:1" } })
    expect(url).toBe(UPLOAD_URL)
    return new Response(null, {
      status: 307,
      headers: { location: "https://attacker.test/secret-signed-location" },
    })
  }
  const result = await Effect.runPromise(
    Effect.flip(publish).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, fakeFetch),
    ),
  )
  expect(result).toMatchObject({ reason: "rejected", message: "Provider returned HTTP 307" })
  expect(methods).toEqual(["GET", "POST", "PUT"])
})
