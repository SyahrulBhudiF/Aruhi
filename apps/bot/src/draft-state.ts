import { DurableObject } from "cloudflare:workers"

type DraftStatus = "publishing" | "cancelled" | { readonly result: string }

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
        return { claimed: false, result: typeof status === "object" ? status.result : undefined }
      await txn.put("status", action)
      await txn.setAlarm(expiresAt)
      return { claimed: true, result: undefined }
    })
  }

  async finish(result: string) {
    await this.ctx.storage.transaction(async (txn) => {
      if ((await txn.get("status")) === "publishing") await txn.put("status", { result })
    })
  }

  async alarm() {
    await this.ctx.storage.deleteAll()
  }
}
