import { Effect } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { expect, it } from "vitest"
import { download } from "./download.ts"

const run = (
  url: string,
  response: (request: Parameters<typeof HttpClientResponse.fromWeb>[0]) => Response,
) => {
  const fake = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, response(request))),
  )
  return download(url).pipe(
    Effect.provideService(HttpClient.HttpClient, fake),
    Effect.flip,
    Effect.runPromise,
  )
}

it("rejects URLs outside Discord's CDN", async () => {
  const error = await run("https://evil.example/attachments/x.png", () => new Response("x"))
  expect(error.message).toBe("Invalid Discord attachment URL.")
})

it("rejects a non-image attachment", async () => {
  const error = await run(
    "https://cdn.discordapp.com/attachments/1/2/file.txt",
    () => new Response("x", { headers: { "content-type": "text/plain" } }),
  )
  expect(error.message).toBe("The Discord attachment was not an accepted image.")
})
