import { Context } from "effect"
import type { StorageEnv } from "@cm/storage"

/** Worker bindings and secrets. They are declared in `alchemy.run.ts` and read from `apps/bot/.env`. */
export interface WorkerEnv extends StorageEnv {
  readonly DISCORD_APPLICATION_ID: string
  readonly DISCORD_PUBLIC_KEY: string
  readonly DISCORD_BOT_TOKEN: string
  /** Per-Discord-user account tokens. */
  readonly CONFIG: KVNamespace
  readonly LINKEDIN_API_VERSION: string
  readonly INSTAGRAM_API_VERSION: string
}

export class Env extends Context.Service<Env, WorkerEnv>()("cm/Env") {}

/** Lets a handler answer Discord now and keep working afterwards (`ctx.waitUntil`). */
export class Background extends Context.Service<
  Background,
  { readonly run: (work: import("effect").Effect.Effect<void>) => void }
>()("cm/Background") {}
