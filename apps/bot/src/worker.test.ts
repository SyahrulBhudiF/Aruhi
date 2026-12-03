import { afterEach, beforeAll, expect, it, vi } from "vitest"
import type { WorkerEnv } from "./env.ts"
import { fetch as workerFetch } from "./worker.ts"

type InteractionBody = {
  type: number
  data: {
    embeds: Array<{
      title?: string
      description?: string
      image?: { url?: string }
      fields?: Array<{ name: string; value: string }>
    }>
    components: Array<Record<string, unknown>>
  }
}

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
  for (const customId of [
    "cancel",
    "toggle:linkedin:linkedin",
    "publish:linkedin",
    "edit:linkedin",
    "alt:linkedin",
  ]) {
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

it("creates a draft with every attached image", async () => {
  const { send } = fixture()
  const interaction = {
    id: snowflake(),
    application_id: "1234",
    type: 2,
    token: "fixture-interaction-token",
    data: {
      id: "post-command",
      name: "post",
      type: 1,
      options: [
        { name: "text", type: 3, value: "Two images" },
        { name: "image", type: 11, value: "att1" },
        { name: "image2", type: 11, value: "att2" },
      ],
      resolved: {
        attachments: {
          att1: {
            id: "att1",
            url: "https://cdn.discordapp.com/attachments/1/2/one.png",
            content_type: "image/png",
            size: 100,
          },
          att2: {
            id: "att2",
            url: "https://cdn.discordapp.com/attachments/1/2/two.png",
            content_type: "image/jpeg",
            size: 200,
          },
        },
      },
    },
    user: { id: owner },
  }

  const response = await send(await request(interaction))
  const body = (await response.json()) as InteractionBody
  expect(body).toMatchObject({ type: 4, data: { flags: 64 } })
  expect(body.data.embeds).toHaveLength(3)
  expect(body.data.embeds[0]).toMatchObject({
    title: "LinkedIn caption",
    description: "Two images",
  })
  expect(body.data.embeds[1]).toMatchObject({
    title: "Image 1",
    image: { url: "https://cdn.discordapp.com/attachments/1/2/one.png" },
  })
  expect(body.data.embeds[2]).toMatchObject({
    title: "Image 2",
    image: { url: "https://cdn.discordapp.com/attachments/1/2/two.png" },
  })
})

it("opens the editor with caption and image replacement fields", async () => {
  const { send } = fixture()
  const response = await send(await request(component("edit:linkedin")))
  const body = (await response.json()) as InteractionBody
  expect(body).toMatchObject({
    type: 9,
    data: { custom_id: "edit:linkedin", title: "Edit draft" },
  })
  expect(body.data.components).toHaveLength(2)
  expect(body.data.components[0]).toMatchObject({
    type: 18,
    label: "LinkedIn caption",
    component: { type: 4, custom_id: "caption_linkedin", value: "Sample caption" },
  })
  expect(body.data.components[1]).toMatchObject({
    type: 18,
    component: { type: 19, custom_id: "images", min_values: 0, max_values: 4 },
  })
})

it("replaces the draft images with files uploaded in the editor", async () => {
  const { send } = fixture()
  const interaction = {
    id: snowflake(),
    application_id: "1234",
    type: 5,
    token: "fixture-interaction-token",
    data: {
      custom_id: "edit:linkedin",
      components: [
        {
          type: 18,
          component: { type: 4, custom_id: "caption_linkedin", value: "New caption" },
        },
        {
          type: 18,
          component: { type: 19, custom_id: "images", values: ["att1", "att2"] },
        },
      ],
      resolved: {
        attachments: {
          att1: {
            id: "att1",
            url: "https://cdn.discordapp.com/attachments/3/4/new-one.png",
            content_type: "image/png",
            size: 100,
          },
          att2: {
            id: "att2",
            url: "https://cdn.discordapp.com/attachments/3/4/new-two.webp",
            content_type: "image/webp",
            size: 200,
          },
        },
      },
    },
    user: { id: owner },
    message: {
      id: snowflake(),
      interaction_metadata: { user: { id: owner } },
      embeds: [{ title: "LinkedIn caption", description: "Old caption", image: { url: imageUrl } }],
    },
  }

  const response = await send(await request(interaction))
  const body = (await response.json()) as InteractionBody
  expect(body).toMatchObject({ type: 7 })
  expect(body.data.embeds).toHaveLength(3)
  expect(body.data.embeds[0]).toMatchObject({
    title: "LinkedIn caption",
    description: "New caption",
  })
  expect(body.data.embeds[1]).toMatchObject({
    title: "Image 1",
    image: { url: "https://cdn.discordapp.com/attachments/3/4/new-one.png" },
  })
  expect(body.data.embeds[2]).toMatchObject({
    title: "Image 2",
    image: { url: "https://cdn.discordapp.com/attachments/3/4/new-two.webp" },
  })
})

it("opens the per-image alt-text editor", async () => {
  const { send } = fixture()
  const interaction = {
    id: snowflake(),
    application_id: "1234",
    type: 3,
    token: "fixture-interaction-token",
    data: { custom_id: "alt:linkedin", component_type: 2 },
    user: { id: owner },
    message: {
      id: snowflake(),
      interaction_metadata: { user: { id: owner } },
      embeds: [
        { title: "LinkedIn caption", description: "Caption" },
        {
          title: "Image 1",
          image: { url: imageUrl },
          fields: [{ name: "Alt text", value: "Old one" }],
        },
        {
          title: "Image 2",
          image: { url: "https://cdn.discordapp.com/attachments/1/2/two.jpg" },
          fields: [{ name: "Alt text", value: "Old two" }],
        },
      ],
    },
  }

  const response = await send(await request(interaction))
  const body = (await response.json()) as InteractionBody
  expect(body).toMatchObject({
    type: 9,
    data: { custom_id: "alt:linkedin", title: "Edit alt text" },
  })
  expect(body.data.components).toHaveLength(2)
  expect(body.data.components[0]).toMatchObject({
    type: 18,
    label: "Image 1 alt text",
    component: { type: 4, custom_id: "alt_1", value: "Old one" },
  })
  expect(body.data.components[1]).toMatchObject({
    type: 18,
    label: "Image 2 alt text",
    component: { type: 4, custom_id: "alt_2", value: "Old two" },
  })
})

it("saves and clears alt text per image", async () => {
  const { send } = fixture()
  const interaction = {
    id: snowflake(),
    application_id: "1234",
    type: 5,
    token: "fixture-interaction-token",
    data: {
      custom_id: "alt:linkedin",
      components: [
        { type: 18, component: { type: 4, custom_id: "alt_1", value: "New one" } },
        { type: 18, component: { type: 4, custom_id: "alt_2", value: "" } },
      ],
    },
    user: { id: owner },
    message: {
      id: snowflake(),
      interaction_metadata: { user: { id: owner } },
      embeds: [
        { title: "LinkedIn caption", description: "Caption" },
        {
          title: "Image 1",
          image: { url: imageUrl },
          fields: [{ name: "Alt text", value: "Old one" }],
        },
        {
          title: "Image 2",
          image: { url: "https://cdn.discordapp.com/attachments/1/2/two.jpg" },
          fields: [{ name: "Alt text", value: "Old two" }],
        },
      ],
    },
  }

  const response = await send(await request(interaction))
  const body = (await response.json()) as InteractionBody
  expect(body).toMatchObject({ type: 7 })
  expect(body.data.embeds).toHaveLength(3)
  expect(body.data.embeds[1]).toMatchObject({
    title: "Image 1",
    fields: [{ name: "Alt text", value: "New one" }],
  })
  expect(body.data.embeds[2]).toMatchObject({
    title: "Image 2",
  })
  expect(body.data.embeds[2]?.fields).toBeUndefined()
})

it("rejects a non-image upload before changing the draft", async () => {
  const f = fixture()
  const interaction = {
    id: snowflake(),
    application_id: "1234",
    type: 5,
    token: "fixture-interaction-token",
    data: {
      custom_id: "edit:linkedin",
      components: [
        {
          type: 18,
          component: { type: 4, custom_id: "caption_linkedin", value: "New caption" },
        },
        {
          type: 18,
          component: { type: 19, custom_id: "images", values: ["att1"] },
        },
      ],
      resolved: {
        attachments: {
          att1: {
            id: "att1",
            url: "https://cdn.discordapp.com/attachments/3/4/bad.pdf",
            content_type: "application/pdf",
            size: 100,
          },
        },
      },
    },
    user: { id: owner },
    message: {
      id: snowflake(),
      interaction_metadata: { user: { id: owner } },
      embeds: [{ title: "LinkedIn caption", description: "Old caption", image: { url: imageUrl } }],
    },
  }

  const response = await f.send(await request(interaction))
  expect(await response.json()).toMatchObject({
    type: 4,
    data: { content: "Each image must be a JPEG, PNG or WebP file." },
  })
  expect(f.claim).not.toHaveBeenCalled()
  expect(f.wait).toHaveLength(0)
})
