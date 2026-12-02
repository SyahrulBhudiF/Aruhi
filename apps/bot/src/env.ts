import { Context, type Effect } from "effect"
import type { StorageEnv } from "@cm/storage"
import type { AccountStore } from "./account-store.ts"
import type { DraftState } from "./draft-state.ts"

/** Worker bindings and secrets. They are declared in `alchemy.run.ts` and read from `apps/bot/.env`. */
export interface WorkerEnv extends StorageEnv {
  readonly DISCORD_APPLICATION_ID: string
  readonly DISCORD_PUBLIC_KEY: string
  readonly DISCORD_BOT_TOKEN: string
  /** Legacy account records, read only during migration. */
  readonly CONFIG: KVNamespace
  readonly ACCOUNTS: DurableObjectNamespace<AccountStore>
  readonly ACCOUNT_ENCRYPTION_KEY: string
  readonly DRAFTS: DurableObjectNamespace<DraftState>
  readonly LINKEDIN_API_VERSION: string
  readonly INSTAGRAM_API_VERSION: string
}

export class Env extends Context.Service<Env, WorkerEnv>()("aruhi/Env") {}

/** Lets a handler answer Discord now and keep working afterwards (`ctx.waitUntil`). */
export class Background extends Context.Service<
  Background,
  { readonly run: (work: Effect.Effect<void>) => void }
>()("aruhi/Background") {}
