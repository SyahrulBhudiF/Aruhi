import { Effect } from "effect"
import { Ix } from "dfx"
import { UPDATE_MESSAGE } from "../responses.ts"

export const cancel = Ix.messageComponent(
  Ix.id("cancel"),
  Effect.succeed({
    type: UPDATE_MESSAGE,
    data: { content: "Cancelled.", embeds: [], components: [] },
  } as const),
)
