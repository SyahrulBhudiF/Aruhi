import { DurableObject } from "cloudflare:workers"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/durable-sqlite"
import { migrate } from "drizzle-orm/durable-sqlite/migrator"
import { Schema } from "effect"
import { accountRecord } from "./account-db-schema.ts"
import migrations from "./account-migrations/migrations.js"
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

const ACCOUNT_ID = 1
type AccountRecord = typeof accountRecord.$inferSelect
type EncryptedAccount = Pick<AccountRecord, "iv" | "ciphertext">
const AccountJsonSchema = Schema.fromJsonString(AccountConfigSchema)
const decodeKey = Schema.decodeUnknownSync(Schema.Uint8ArrayFromBase64)
const decodeAccountJson = Schema.decodeUnknownSync(AccountJsonSchema)
const encodeAccountJson = Schema.encodeSync(AccountJsonSchema)
const encodeAccount = Schema.encodeSync(AccountConfigSchema)
const decodePlatform = Schema.decodeUnknownSync(PlatformSchema)
const decodeToken = Schema.decodeUnknownSync(AccountTokenSchema)
const utf8 = new TextEncoder()
const decodeUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })

export class AccountStore extends DurableObject<AccountStoreEnv> {
  readonly #db = drizzle(this.ctx.storage)

  constructor(ctx: DurableObjectState, env: AccountStoreEnv) {
    super(ctx, env)
    void ctx.blockConcurrencyWhile(() => migrate(this.#db, migrations))
  }

  async readAccount(): Promise<typeof AccountConfigSchema.Encoded> {
    try {
      const key = await this.#importKey()
      const { stored, legacy } = await this.#readSource()
      if (stored) return encodeAccount(await this.#decrypt(key, stored))
      // A legacy KV miss is not authoritative. Only a mutation or successful import writes a row.
      if (legacy === null) return {}
      const account = decodeAccountJson(legacy)
      if (this.#insert(await this.#encrypt(key, account))) return encodeAccount(account)
      return encodeAccount(await this.#decrypt(key, this.#select()!))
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
        )
        // Web Crypto can yield to another RPC. Only replace the revision we decrypted.
        const committed = current
          ? this.#db
              .update(accountRecord)
              .set({ ...encrypted, revision: current.revision + 1 })
              .where(eq(accountRecord.revision, current.revision))
              .returning({ id: accountRecord.id })
              .get()
          : this.#insert(encrypted)
        if (committed) return hasAccountToken(previous)
        current = this.#select()
      }
    } catch {
      throw new Error("Account storage is unavailable.")
    }
  }

  #select() {
    return this.#db.select().from(accountRecord).where(eq(accountRecord.id, ACCOUNT_ID)).get()
  }

  #insert(encrypted: EncryptedAccount) {
    return this.#db
      .insert(accountRecord)
      .values({ id: ACCOUNT_ID, revision: 1, ...encrypted })
      .onConflictDoNothing()
      .returning({ id: accountRecord.id })
      .get()
  }

  async #readSource() {
    const stored = this.#select()
    if (stored) return { stored, legacy: null }
    const name = this.ctx.id.name
    if (!name) throw new Error("Account storage requires a named object.")
    const legacy = await this.env.CONFIG.get(`discord:${name}`)
    return { stored: this.#select(), legacy }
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

  async #encrypt(key: CryptoKey, account: AccountConfig): Promise<EncryptedAccount> {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: this.#additionalData() },
      key,
      utf8.encode(encodeAccountJson(account)),
    )
    return { iv: iv.buffer, ciphertext }
  }
}
