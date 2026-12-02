import { Clock, Effect, Layer } from "effect"
import { makeSimpleHandler } from "dfx/webhooks"
import { interactions } from "./commands/index.ts"
import { Background, type WorkerEnv } from "./env.ts"
import { requestLayer } from "./layers.ts"

const handle = makeSimpleHandler(interactions)
const MAX_INTERACTION_BYTES = 1024 * 1024
const MAX_SIGNATURE_AGE_SECONDS = 5 * 60

export const fetch = (request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> =>
  request.method !== "POST"
    ? Promise.resolve(new Response("Discord interactions endpoint", { status: 405 }))
    : respond(request, env, ctx)

const respond = (request: Request, env: WorkerEnv, ctx: ExecutionContext) =>
  Effect.gen(function* () {
    const timestamp = request.headers.get("x-signature-timestamp") ?? ""
    const signature = request.headers.get("x-signature-ed25519") ?? ""
    const now = yield* Clock.currentTimeMillis
    if (
      !/^\d{1,12}$/.test(timestamp) ||
      !/^[0-9a-f]{128}$/i.test(signature) ||
      Math.abs(now / 1000 - Number(timestamp)) > MAX_SIGNATURE_AGE_SECONDS
    )
      return new Response("Bad signature", { status: 401 })
    const rawBody = request.body
    if (!rawBody || Number(request.headers.get("content-length")) > MAX_INTERACTION_BYTES)
      return new Response("Invalid interaction body", { status: 400 })

    const body = yield* Effect.tryPromise({
      try: (signal) => {
        let size = 0
        const limit = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            size += chunk.byteLength
            if (size > MAX_INTERACTION_BYTES)
              controller.error(new Error("Interaction body too large"))
            else controller.enqueue(chunk)
          },
        })
        return new Response(rawBody.pipeThrough(limit, { signal })).text()
      },
      catch: () => ({ _tag: "InvalidInteractionBody" as const }),
    }).pipe(Effect.timeout("2 seconds"))
    const background = Layer.succeed(Background, {
      run: (work) => void ctx.waitUntil(Effect.runPromise(work)),
    })
    const result = yield* handle({ headers: Object.fromEntries(request.headers), body }).pipe(
      Effect.provide(background),
    )
    return Response.json(result)
  }).pipe(
    Effect.catchTag("BadWebhookSignature", () =>
      Effect.succeed(new Response("Bad signature", { status: 401 })),
    ),
    Effect.catchCause(() =>
      Effect.logWarning("Interaction failed").pipe(
        Effect.as(new Response("Bad request", { status: 400 })),
      ),
    ),
    Effect.provide(requestLayer(env)),
    Effect.runPromise,
  )
