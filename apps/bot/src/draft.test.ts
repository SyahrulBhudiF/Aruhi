import { describe, expect, it } from "vitest"
import { selectionOf } from "./draft.ts"

describe("selectionOf", () => {
  it("reads the list from a publish custom id", () => {
    expect(selectionOf("publish:linkedin")).toEqual(["linkedin"])
    expect(selectionOf("publish:linkedin,instagram")).toEqual(["linkedin", "instagram"])
    expect(selectionOf("publish:")).toEqual([])
  })

  it("reads the list from a toggle custom id", () => {
    expect(selectionOf("toggle:linkedin:linkedin,instagram")).toEqual(["linkedin", "instagram"])
    expect(selectionOf("toggle:instagram:")).toEqual([])
  })
})
