import { Effect, Layer } from "effect"
import { makeSimpleHandler } from "dfx/webhooks"
import { interactions } from "./commands/index.ts"
import { Background, type WorkerEnv } from "./env.ts"
import { requestLayer } from "./layers.ts"

const handle = makeSimpleHandler(interactions)

export const fetch = (request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> =>
  request.method !== "POST"
    ? Promise.resolve(new Response("Discord interactions endpoint", { status: 405 }))
    : respond(request, env, ctx)

const respond = async (request: Request, env: WorkerEnv, ctx: ExecutionContext) => {
  const headers = Object.fromEntries(request.headers)
  const body = await request.text()

  return Effect.gen(function* () {
    const context = yield* Effect.context<never>()
    const background = Layer.succeed(Background, {
      run: (work) => void ctx.waitUntil(Effect.runPromiseWith(context)(work)),
    })

    return yield* handle({ headers, body }).pipe(Effect.provide(background))
  }).pipe(
    Effect.map((r) => Response.json(r)),
    Effect.catchTag("BadWebhookSignature", () =>
      Effect.succeed(new Response("Bad signature", { status: 401 })),
    ),
    Effect.catch((e) =>
      Effect.logError("Interaction failed", e).pipe(
        Effect.as(new Response("Bad request", { status: 400 })),
      ),
    ),
    Effect.provide(requestLayer(env)),
    Effect.runPromise,
  )
}
