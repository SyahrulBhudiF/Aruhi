import { DurableObject } from "cloudflare:workers"
import type { PublishError } from "@cm/core"
import type { Platform } from "./account-schema.ts"

export type PublishOutcome =
  | { readonly platform: Platform; readonly ok: true; readonly url: string | undefined }
  | {
      readonly platform: Platform
      readonly ok: false
      readonly reason: PublishError["reason"]
      readonly message: string
      readonly retryable: boolean
    }

type DraftStatus =
  | "publishing"
  | "cancelled"
  | { readonly result: string }
  | { readonly outcomes: ReadonlyArray<PublishOutcome>; readonly summary: string }
  | {
      readonly outcomes: ReadonlyArray<PublishOutcome>
      readonly summary: string
      readonly retrying: true
    }

/** One instance per Discord draft message. Never repeat an uncertain publish. */
export class DraftState extends DurableObject {
  async isClosed() {
    return (await this.ctx.storage.get("status")) !== undefined
  }

  claim(
    action: "publishing" | "cancelled",
    expiresAt: number,
  ): Promise<{
    readonly claimed: boolean
    readonly result: string | undefined
  }> {
    return this.ctx.storage.transaction(async (txn) => {
      if (expiresAt <= Date.now()) return { claimed: false, result: undefined }
      const status = await txn.get<DraftStatus>("status")
      if (status !== undefined)
        return {
          claimed: false,
          result:
            typeof status === "object"
              ? "result" in status
                ? status.result
                : status.summary
              : undefined,
        }
      await txn.put("status", action)
      await txn.setAlarm(expiresAt)
      return { claimed: true, result: undefined }
    })
  }

  async finish(outcomes: ReadonlyArray<PublishOutcome>, summary: string) {
    // A publish that started on the previous Worker may still call the old string signature.
    if (!Array.isArray(outcomes)) return
    await this.ctx.storage.transaction(async (txn) => {
      const status = await txn.get<DraftStatus>("status")
      if (status === "publishing" || (typeof status === "object" && "retrying" in status))
        await txn.put("status", { outcomes, summary })
    })
  }

  /** Claims only failures that are safe to repeat; network failures stay uncertain. */
  retry(
    expiresAt: number,
    connected: ReadonlyArray<Platform>,
  ): Promise<{
    readonly claimed: boolean
    readonly failed: ReadonlyArray<Platform>
    readonly missing: ReadonlyArray<Platform>
    readonly outcomes: ReadonlyArray<PublishOutcome>
    readonly summary: string | undefined
    readonly retrying: boolean
  }> {
    return this.ctx.storage.transaction(async (txn) => {
      if (expiresAt <= Date.now())
        return {
          claimed: false,
          failed: [],
          missing: [],
          outcomes: [],
          summary: undefined,
          retrying: false,
        }
      const status = await txn.get<DraftStatus>("status")
      if (typeof status !== "object" || !("outcomes" in status))
        return {
          claimed: false,
          failed: [],
          missing: [],
          outcomes: [],
          summary: undefined,
          retrying: false,
        }
      if ("retrying" in status)
        return {
          claimed: false,
          failed: [],
          missing: [],
          outcomes: status.outcomes,
          summary: status.summary,
          retrying: true,
        }

      const failed = status.outcomes
        .filter((outcome) => !outcome.ok && outcome.retryable)
        .map((outcome) => outcome.platform)
      const missing = failed.filter((platform) => !connected.includes(platform))
      if (failed.length === 0 || missing.length > 0)
        return {
          claimed: false,
          failed,
          missing,
          outcomes: status.outcomes,
          summary: status.summary,
          retrying: false,
        }

      await txn.put("status", { ...status, retrying: true })
      await txn.setAlarm(expiresAt)
      return {
        claimed: true,
        failed,
        missing: [],
        outcomes: status.outcomes,
        summary: status.summary,
        retrying: false,
      }
    })
  }

  async alarm() {
    await this.ctx.storage.deleteAll()
  }
}
