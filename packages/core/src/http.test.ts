import { Effect, Fiber, Schema } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { HttpClientError, TransportError } from "effect/http/HttpClientError"
import * as Req from "effect/http/HttpClientRequest"
import * as Response from "effect/http/HttpClientResponse"
import * as TestClock from "effect/testing/TestClock"
import { expect, it } from "vitest"
import { PlatformClient } from "./http.ts"

const SECRET = "private-provider-value"
const URL = `https://provider.example/${SECRET}?signed=${SECRET}`
const get = Req.get(URL)

const run = <A, E, R>(fake: HttpClient.HttpClient, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(PlatformClient.layer("test")),
    Effect.provideService(HttpClient.HttpClient, fake),
  )

const transportFailure = (request: Req.HttpClientRequest) =>
  Effect.fail(
    new HttpClientError({ reason: new TransportError({ request, cause: new Error(SECRET) }) }),
  )

it("retries transient read errors, with a single cap across status and transport errors", async () => {
  let calls = 0
  const fake = HttpClient.make((request) => {
    calls++
    if (calls === 2) return transportFailure(request)
    return Effect.succeed(
      Response.fromWeb(request, new globalThis.Response(SECRET, { status: 503 })),
    )
  })
  const query = PlatformClient.use((client) => client.json(get, Schema.String))
  const failure = await Effect.runPromise(Effect.flip(run(fake, query)))
  expect(failure).toMatchObject({ reason: "rejected", message: "Provider returned HTTP 503" })
  expect(calls).toBe(3)
})

it.each([Req.post(URL), Req.put(URL)])(
  "never retries a write on status or transport failure %#",
  async (request) => {
    let calls = 0
    const fake = HttpClient.make((outgoing) => {
      calls++
      if (calls === 1) return transportFailure(outgoing)
      return Effect.succeed(
        Response.fromWeb(outgoing, new globalThis.Response(SECRET, { status: 503 })),
      )
    })
    const first = PlatformClient.use((client) => client.json(request, Schema.String))
    const second = PlatformClient.use((client) => client.headers(request))
    const transport = await Effect.runPromise(Effect.flip(run(fake, first)))
    expect(transport).toMatchObject({
      reason: "network",
      message: "Could not complete the provider request",
    })
    expect(calls).toBe(1)
    const status = await Effect.runPromise(Effect.flip(run(fake, second)))
    expect(status).toMatchObject({ reason: "rejected", message: "Provider returned HTTP 503" })
    expect(calls).toBe(2)
  },
)

it.each([
  [SECRET, "malformed JSON"],
  [JSON.stringify({ count: SECRET }), "schema mismatch"],
])("does not expose provider content on decode failure: %s (%s)", async (body) => {
  const fake = HttpClient.make((request) =>
    Effect.succeed(Response.fromWeb(request, new globalThis.Response(body))),
  )
  const query = PlatformClient.use((client) =>
    client.json(get, Schema.Struct({ count: Schema.Number })),
  )
  const failure = await Effect.runPromise(Effect.flip(run(fake, query)))
  expect(failure).toMatchObject({
    reason: "rejected",
    message: "Provider returned an invalid response",
  })
})

it("limits streamed JSON size even if the payload would otherwise decode", async () => {
  const fake = HttpClient.make((request) =>
    Effect.succeed(Response.fromWeb(request, globalThis.Response.json("x".repeat(256 * 1024)))),
  )
  const query = PlatformClient.use((client) => client.json(get, Schema.String))
  const failure = await Effect.runPromise(Effect.flip(run(fake, query)))
  expect(failure).toMatchObject({
    reason: "rejected",
    message: "Provider returned an invalid response",
  })
})

it.each(["headers", "body"])("times out and aborts a request stalled at %s", async (stallAt) => {
  let signal: AbortSignal | undefined
  const fake = HttpClient.make((request, _url, abortSignal) => {
    signal = abortSignal
    if (stallAt === "headers") return Effect.never
    return Effect.succeed(Response.fromWeb(request, new globalThis.Response(new ReadableStream())))
  })
  const query = PlatformClient.use((client) => client.json(get, Schema.String))
  const failure = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.flip(run(fake, query)))
      yield* TestClock.adjust("10 seconds")
      return yield* Fiber.join(fiber)
    }).pipe(Effect.provide(TestClock.layer())),
  )
  expect(failure).toMatchObject({ reason: "network", message: "Provider request timed out" })
  expect(signal?.aborted).toBe(true)
})
