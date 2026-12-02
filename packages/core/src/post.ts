export type Platform = "linkedin" | "instagram"

/** A JPEG that is also reachable on the public internet (Instagram fetches it by URL). */
export interface Image {
  readonly bytes: Uint8Array
  readonly url: string
}

export interface Post {
  readonly text: string
  readonly image: Image
}

export interface Published {
  readonly platform: Platform
  readonly url: string | undefined
}
