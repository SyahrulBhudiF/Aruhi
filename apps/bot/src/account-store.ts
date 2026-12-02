import { DurableObject } from "cloudflare:workers"
import { Schema } from "effect"
import {
  AccountConfigSchema,
  AccountTokenSchema,
  PlatformSchema,
  type AccountConfig,
  type Platform,
} from "./account-schema.ts"
import { hasAccountToken } from "./accounts.ts"

interface AccountStoreEnv {
  readonly CONFIG: KVNamespace
  readonly ACCOUNT_ENCRYPTION_KEY: string
}

const STORAGE_KEY = "account"
const EncryptedAccountSchema = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Number,
  iv: Schema.Uint8Array,
  ciphertext: Schema.Uint8Array,
})
type EncryptedAccount = typeof EncryptedAccountSchema.Type
const AccountJsonSchema = Schema.fromJsonString(AccountConfigSchema)
const decodeKey = Schema.decodeUnknownSync(Schema.Uint8ArrayFromBase64)
const decodeEncryptedAccount = Schema.decodeUnknownSync(EncryptedAccountSchema)
const decodeAccountJson = Schema.decodeUnknownSync(AccountJsonSchema)
const encodeAccountJson = Schema.encodeSync(AccountJsonSchema)
const encodeAccount = Schema.encodeSync(AccountConfigSchema)
const decodePlatform = Schema.decodeUnknownSync(PlatformSchema)
const decodeToken = Schema.decodeUnknownSync(AccountTokenSchema)
const utf8 = new TextEncoder()
const decodeUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })

export class AccountStore extends DurableObject<AccountStoreEnv> {
  async readAccount(): Promise<typeof AccountConfigSchema.Encoded> {
    try {
      const key = await this.#importKey()
      const { stored, legacy } = await this.#readSource()
      if (stored) return encodeAccount(await this.#decrypt(key, stored))
      // A legacy KV miss is not authoritative. Only a successful import writes a record.
      if (legacy === null) return {}
      const account = decodeAccountJson(legacy)
      if (await this.#compareAndSwap(undefined, await this.#encrypt(key, account, 1))) {
        return encodeAccount(account)
      }
      return encodeAccount(await this.#decrypt(key, (await this.#readStored())!))
    } catch {
      // Do not expose input values carried by schema or binding errors over RPC.
      throw new Error("Account storage is unavailable.")
    }
  }

  /** A null token disconnects the platform. Returns whether it was previously connected. */
  async updateAccount(platform: Platform, token: string | null): Promise<boolean> {
    try {
      const field = decodePlatform(platform)
      const next = decodeToken(token)
      const key = await this.#importKey()
      const { stored, legacy } = await this.#readSource()
      let current = stored
      for (;;) {
        const account = current
          ? await this.#decrypt(key, current)
          : legacy === null
            ? {}
            : decodeAccountJson(legacy)
        const { [field]: previous, ...other } = account
        const encrypted = await this.#encrypt(
          key,
          next === null ? other : { ...other, [field]: next },
          (current?.revision ?? 0) + 1,
        )
        // Web Crypto can yield to another RPC. Only replace the revision we decrypted.
        if (await this.#compareAndSwap(current, encrypted)) return hasAccountToken(previous)
        current = await this.#readStored()
      }
    } catch {
      throw new Error("Account storage is unavailable.")
    }
  }

  async #readStored(): Promise<EncryptedAccount | undefined> {
    const stored = await this.ctx.storage.get<unknown>(STORAGE_KEY)
    if (stored === undefined) return undefined
    const record = decodeEncryptedAccount(stored)
    if (record.iv.byteLength !== 12) throw new Error("Invalid account record.")
    return record
  }

  async #readSource(): Promise<{
    readonly stored: EncryptedAccount | undefined
    readonly legacy: string | null
  }> {
    const stored = await this.#readStored()
    if (stored) return { stored, legacy: null }
    const name = this.ctx.id.name
    if (!name) throw new Error("Account storage requires a named object.")
    const legacy = await this.env.CONFIG.get(`discord:${name}`)
    // Another request may have imported the account while KV was in flight.
    return { stored: await this.#readStored(), legacy }
  }

  async #compareAndSwap(
    expected: EncryptedAccount | undefined,
    next: EncryptedAccount,
  ): Promise<boolean> {
    return this.ctx.storage.transaction(async (txn) => {
      const stored = await txn.get<unknown>(STORAGE_KEY)
      if (expected === undefined) {
        if (stored !== undefined) return false
      } else {
        if (stored === undefined) return false
        if (decodeEncryptedAccount(stored).revision !== expected.revision) return false
      }
      txn.put(STORAGE_KEY, next)
      return true
    })
  }

  async #importKey(): Promise<CryptoKey> {
    const bytes = decodeKey(this.env.ACCOUNT_ENCRYPTION_KEY)
    if (bytes.byteLength !== 32) throw new Error("Invalid account encryption key.")
    return crypto.subtle.importKey("raw", bytes.slice(), "AES-GCM", false, ["encrypt", "decrypt"])
  }

  #additionalData() {
    return utf8.encode(`aruhi:account:v1:${this.ctx.id.toString()}`)
  }

  async #decrypt(key: CryptoKey, { iv, ciphertext }: EncryptedAccount) {
    const json = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: this.#additionalData() },
      key,
      ciphertext,
    )
    return decodeAccountJson(decodeUtf8.decode(json))
  }

  async #encrypt(
    key: CryptoKey,
    account: AccountConfig,
    revision: number,
  ): Promise<EncryptedAccount> {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: this.#additionalData() },
      key,
      utf8.encode(encodeAccountJson(account)),
    )
    return { version: 1, revision, iv, ciphertext: new Uint8Array(ciphertext) }
  }
}
