import { afterEach, beforeAll, expect, it, vi } from "vitest"
import type { WorkerEnv } from "./env.ts"
import { fetch as workerFetch } from "./worker.ts"

const endpoint = "https://bot.example.test"
const imageUrl = "https://cdn.discordapp.com/attachments/1/2/post.jpg?ex=example"
const owner = "111"
const snowflake = (time = Date.now() - 1000) =>
  String(((BigInt(time) - 1_420_070_400_000n) << 22n) + 1n)
let keyPair: CryptoKeyPair
let publicKey: string
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")

beforeAll(async () => {
  const keys = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  if (!("publicKey" in keys)) throw new Error("Expected an Ed25519 key pair")
  keyPair = keys
  const raw = await crypto.subtle.exportKey("raw", keyPair.publicKey)
  if (!(raw instanceof ArrayBuffer)) throw new Error("Expected a raw public key")
  publicKey = hex(raw)
})

afterEach(() => vi.unstubAllGlobals())

const request = async (data: object, timestamp = Math.floor(Date.now() / 1000)) => {
  const body = JSON.stringify(data)
  const signature = await crypto.subtle.sign(
    "Ed25519",
    keyPair.privateKey,
    new TextEncoder().encode(`${timestamp}${body}`),
  )
  return new Request(endpoint, {
    method: "POST",
    headers: {
      "x-signature-timestamp": String(timestamp),
      "x-signature-ed25519": hex(signature),
    },
    body,
  })
}

const fixture = () => {
  let status: "publishing" | "cancelled" | undefined
  let result: string | undefined
  const claim = vi.fn(async (action: "publishing" | "cancelled") => {
    if (status !== undefined) return { claimed: false, result }
    status = action
    return { claimed: true, result: undefined }
  })
  const readAccount = vi.fn(async () => ({ linkedin: "fixture-linkedin-token" }))
  const wait: Promise<unknown>[] = []
  const env = {
    DISCORD_APPLICATION_ID: "1234",
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_BOT_TOKEN: "fixture-discord-token",
    ACCOUNTS: { getByName: () => ({ readAccount }) },
    DRAFTS: {
      getByName: () => ({
        claim,
        isClosed: async () => status !== undefined,
        finish: async (content: string) => {
          result = content
        },
      }),
    },
  } as unknown as WorkerEnv
  const ctx = {
    waitUntil: (effect: Promise<unknown>) => wait.push(effect),
  } as unknown as ExecutionContext
  return { send: (r: Request) => workerFetch(r, env, ctx), wait, claim, readAccount }
}

const component = (
  customId: string,
  clicker = owner,
  draftOwner: string | null = owner,
  messageId = snowflake(),
) => ({
  id: snowflake(),
  application_id: "1234",
  type: 3,
  token: "fixture-interaction-token",
  data: { custom_id: customId, component_type: 2 },
  user: { id: clicker },
  message: {
    id: messageId,
    interaction_metadata: draftOwner ? { user: { id: draftOwner } } : undefined,
    embeds: [{ description: "Sample caption", image: { url: imageUrl } }],
  },
})

it("accepts a freshly signed Discord ping, rejects stale and tampered payloads", async () => {
  const { send } = fixture()
  const now = Math.floor(Date.now() / 1000)
  expect(await (await send(await request({ type: 1 }, now - 290))).json()).toEqual({ type: 1 })
  expect((await send(await request({ type: 1 }, now - 310))).status).toBe(401)
  const signed = await request({ type: 1 }, now)
  const tampered = new Request(endpoint, {
    method: "POST",
    headers: signed.headers,
    body: '{"type":1,"tampered":true}',
  })
  expect((await send(tampered)).status).toBe(401)
})

it("denies all draft actions without a matching owner, before reading accounts or mutating state", async () => {
  const { send, claim, readAccount, wait } = fixture()
  for (const customId of ["cancel", "toggle:linkedin:linkedin", "publish:linkedin"]) {
    for (const draftOwner of ["222", null]) {
      const response = await send(await request(component(customId, owner, draftOwner)))
      expect(await response.json()).toMatchObject({
        type: 4,
        data: { flags: 64, content: expect.stringContaining("Only the owner") },
      })
    }
  }
  expect(claim).not.toHaveBeenCalled()
  expect(readAccount).not.toHaveBeenCalled()
  expect(wait).toHaveLength(0)
})

it("starts only one background job for concurrent deliveries of a publish action", async () => {
  const { send, wait } = fixture()
  const download = vi.fn(() => new Response(null, { status: 404 }))
  vi.stubGlobal("fetch", async (value: URL) =>
    String(value) === imageUrl ? download() : Response.json({ id: "123" }),
  )

  const interaction = component("publish:linkedin")
  const requests = await Promise.all([request(interaction), request(interaction)])
  const replies = await Promise.all(requests.map(async (r) => (await send(r)).json()))
  expect(replies).toContainEqual(expect.objectContaining({ type: 7 }))
  expect(replies).toContainEqual(expect.objectContaining({ type: 4 }))
  expect(wait).toHaveLength(1)
  await Promise.all(wait)
  expect(download).toHaveBeenCalledTimes(1)
  expect(await (await send(await request(interaction))).json()).toMatchObject({
    type: 4,
    data: { content: expect.stringContaining("Discord returned 404") },
  })
})

it("closes an owned draft on cancel and will not publish cancelled or expired drafts", async () => {
  const { send, wait } = fixture()
  const id = snowflake()
  expect(
    await (await send(await request(component("cancel", owner, owner, id)))).json(),
  ).toMatchObject({ type: 7, data: { content: "Cancelled." } })
  expect(
    await (await send(await request(component("publish:linkedin", owner, owner, id)))).json(),
  ).toMatchObject({ type: 4, data: { content: expect.stringContaining("already closed") } })
  const old = snowflake(Date.now() - 25 * 60 * 60 * 1000)
  expect(
    await (await send(await request(component("publish:linkedin", owner, owner, old)))).json(),
  ).toMatchObject({ type: 4, data: { content: expect.stringContaining("Only the owner") } })
  expect(wait).toHaveLength(0)
})

it("acknowledges /account test before checking the providers", async () => {
  const { send, wait } = fixture()
  const calls: Array<{ method: string; url: string }> = []
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const incoming = input instanceof Request ? input : new Request(input, init)
    calls.push({ method: incoming.method, url: incoming.url })
    return Response.json({})
  })
  const interaction = {
    id: snowflake(),
    application_id: "1234",
    type: 2,
    token: "fixture-interaction-token",
    data: {
      id: "account-command",
      name: "account",
      type: 1,
      options: [{ name: "test", type: 1 }],
    },
    user: { id: owner },
  }

  const response = await send(await request(interaction))
  expect(await response.json()).toEqual({ type: 5, data: { flags: 64 } })
  expect(wait).toHaveLength(1)
  await Promise.all(wait)
  expect(calls.some((call) => call.method === "PATCH" && call.url.includes("/webhooks/"))).toBe(
    true,
  )
})
