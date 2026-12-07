import { describe, expect, it } from "vitest"
import {
  availablePlatforms,
  draftComponents,
  draftEmbeds,
  draftFooter,
  linkPreview,
  parseLinkUrl,
  readDraft,
  selectionOf,
} from "./draft.ts"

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

const ids = (row: { components: ReadonlyArray<unknown> }) =>
  row.components.map((c) =>
    "custom_id" in (c as object) ? (c as { custom_id: string }).custom_id : "",
  )

describe("draftComponents", () => {
  it("offers a toggle per connected platform and encodes the selection", () => {
    const rows = draftComponents(["linkedin", "instagram"], ["linkedin", "instagram"], 1)
    expect(rows).toHaveLength(2)
    expect(ids(rows[0]!)).toEqual([
      "toggle:linkedin:linkedin,instagram",
      "toggle:instagram:linkedin,instagram",
    ])
    expect(ids(rows[1]!)).toEqual([
      "edit:linkedin,instagram",
      "alt:linkedin,instagram",
      "publish:linkedin,instagram",
      "cancel",
    ])
  })

  it("skips toggles when only one platform is connected", () => {
    const rows = draftComponents(["linkedin"], ["linkedin"], 1)
    expect(rows).toHaveLength(1)
    expect(ids(rows[0]!)).toEqual(["edit:linkedin", "alt:linkedin", "publish:linkedin", "cancel"])
  })

  it("offers Link instead of Alt text when the draft has no images", () => {
    const rows = draftComponents(["linkedin"], ["linkedin"], 0)
    expect(ids(rows[0]!)).toEqual(["edit:linkedin", "link:linkedin", "publish:linkedin", "cancel"])
  })

  it("marks selected platforms and keeps an empty selection explicit", () => {
    const rows = draftComponents(["linkedin", "instagram"], ["instagram"], 1)
    const labels = rows[0]!.components.map((c) =>
      "label" in (c as object) ? (c as { label: string }).label : "",
    )
    expect(labels).toEqual(["⬜ LinkedIn", "✅ Instagram"])
    expect(draftFooter(["instagram"])).toBe("Draft for Instagram — nothing is posted yet")
    expect(draftFooter([])).toBe("No platform selected — pick at least one")
  })
})

describe("availablePlatforms", () => {
  it("keeps Instagram only when there is an image", () => {
    expect(availablePlatforms(["linkedin", "instagram"], 0)).toEqual(["linkedin"])
    expect(availablePlatforms(["linkedin", "instagram"], 1)).toEqual(["linkedin", "instagram"])
    expect(availablePlatforms(["instagram"], 0)).toEqual([])
  })
})

describe("link previews", () => {
  it("accepts only absolute http(s) links without credentials", () => {
    expect(parseLinkUrl("https://example.com/article")?.href).toBe("https://example.com/article")
    expect(parseLinkUrl(" http://example.com ")?.href).toBe("http://example.com/")
    expect(parseLinkUrl("ftp://example.com")).toBeUndefined()
    expect(parseLinkUrl("javascript:alert(1)")).toBeUndefined()
    expect(parseLinkUrl("https://user:secret@example.com")).toBeUndefined()
    expect(parseLinkUrl("example.com/article")).toBeUndefined()
    expect(parseLinkUrl(`https://example.com/${"a".repeat(1024)}`)).toBeUndefined()
  })

  it("defaults the title to the site and the description to the caption", () => {
    const url = new URL("https://www.example.com/post")

    expect(linkPreview(url, undefined, undefined, "Read this")).toEqual({
      url: "https://www.example.com/post",
      title: "example.com",
      description: "Read this",
    })
    expect(linkPreview(url, "  Custom  ", "  Summary  ", "Caption")).toEqual({
      url: "https://www.example.com/post",
      title: "Custom",
      description: "Summary",
    })
    expect(linkPreview(url, "", "", "")).toEqual({
      url: "https://www.example.com/post",
      title: "example.com",
    })
  })
})

const content = {
  linkedinText: "LinkedIn caption",
  instagramText: "Instagram caption",
  images: [
    { url: "https://cdn.example/one.png", altText: "First image" },
    { url: "https://cdn.example/two.png", altText: "Second image" },
  ],
}

describe("draftEmbeds", () => {
  it("keeps captions whole and gives each image its own alt text", () => {
    const embeds = draftEmbeds(["linkedin", "instagram"], ["linkedin"], content)

    expect(embeds).toHaveLength(4)
    expect(embeds[0]).toMatchObject({
      title: "LinkedIn caption",
      description: "LinkedIn caption",
    })
    expect(embeds[0]?.fields).toBeUndefined()
    expect(embeds[0]?.image).toBeUndefined()
    expect(embeds[1]).toMatchObject({
      title: "Instagram caption",
      description: "Instagram caption",
    })
    expect(embeds[1]?.footer).toBeUndefined()
    expect(embeds[2]).toMatchObject({
      title: "Image 1",
      image: { url: "https://cdn.example/one.png" },
      fields: [{ name: "Alt text", value: "First image" }],
    })
    expect(embeds[3]).toMatchObject({
      title: "Image 2",
      image: { url: "https://cdn.example/two.png" },
      fields: [{ name: "Alt text", value: "Second image" }],
      footer: { text: "Draft for LinkedIn — nothing is posted yet" },
    })
    expect(readDraft(embeds, ["linkedin", "instagram"])).toEqual(content)
  })

  it("round-trips a single Instagram caption", () => {
    const instagramOnly = {
      linkedinText: "",
      instagramText: "Instagram caption",
      images: [{ url: "https://cdn.example/one.png", altText: "First image" }],
    }
    const embeds = draftEmbeds(["instagram"], ["instagram"], instagramOnly)

    expect(embeds).toHaveLength(2)
    expect(embeds[0]).toMatchObject({
      title: "Instagram caption",
      description: "Instagram caption",
    })
    expect(embeds[1]).toMatchObject({
      title: "Image 1",
      image: { url: "https://cdn.example/one.png" },
      fields: [{ name: "Alt text", value: "First image" }],
      footer: { text: "Draft for Instagram — nothing is posted yet" },
    })
    expect(readDraft(embeds, ["instagram"])).toEqual(instagramOnly)
  })

  it("falls back to the first caption when a platform caption is missing", () => {
    const embeds = draftEmbeds(["linkedin"], ["linkedin"], content)

    expect(readDraft(embeds, ["linkedin", "instagram"])).toEqual({
      linkedinText: "LinkedIn caption",
      instagramText: "LinkedIn caption",
      images: content.images,
    })
  })

  it("reads the shared alt text from an older single-image draft", () => {
    const embeds = [
      {
        description: "Old caption",
        image: { url: "https://cdn.example/old.png" },
        fields: [{ name: "Alt text", value: "Old alt" }],
      },
    ]

    expect(readDraft(embeds, ["linkedin"])).toEqual({
      linkedinText: "Old caption",
      instagramText: "",
      images: [{ url: "https://cdn.example/old.png", altText: "Old alt" }],
    })
  })

  it("round-trips a text-only draft", () => {
    const textOnly = { linkedinText: "Text only", instagramText: "", images: [] }
    const embeds = draftEmbeds(["linkedin"], ["linkedin"], textOnly)

    expect(embeds).toHaveLength(1)
    expect(embeds[0]).toMatchObject({
      title: "LinkedIn caption",
      description: "Text only",
      footer: { text: "Draft for LinkedIn — nothing is posted yet" },
    })
    expect(embeds[0]?.fields).toBeUndefined()
    expect(readDraft(embeds, ["linkedin"])).toEqual(textOnly)
  })

  it("overrides the footer for a published result", () => {
    const textOnly = { linkedinText: "Text only", instagramText: "", images: [] }
    const embeds = draftEmbeds(["linkedin"], ["linkedin"], textOnly, "Published to LinkedIn")

    expect(embeds[0]?.footer).toEqual({ text: "Published to LinkedIn" })
  })

  it("round-trips a link preview on the LinkedIn caption", () => {
    const linked = {
      linkedinText: "Read this",
      instagramText: "",
      images: [],
      link: {
        url: "https://example.com/article",
        title: "An article",
        description: "A summary",
      },
    }
    const embeds = draftEmbeds(["linkedin"], ["linkedin"], linked)

    expect(embeds).toHaveLength(1)
    expect(embeds[0]?.fields).toEqual([
      { name: "Link", value: "https://example.com/article" },
      { name: "Link title", value: "An article" },
      { name: "Link description", value: "A summary" },
    ])
    expect(readDraft(embeds, ["linkedin"])).toEqual(linked)
  })

  it("drops an empty link description", () => {
    const linked = {
      linkedinText: "Read this",
      instagramText: "",
      images: [],
      link: { url: "https://example.com/article", title: "An article" },
    }
    const embeds = draftEmbeds(["linkedin"], ["linkedin"], linked)

    expect(embeds[0]?.fields).toEqual([
      { name: "Link", value: "https://example.com/article" },
      { name: "Link title", value: "An article" },
    ])
    expect(readDraft(embeds, ["linkedin"])).toEqual(linked)
  })
})
