/** An opaque platform label such as `"linkedin"`. Core never enumerates the platforms. */
export type Platform = string

/** The account a platform client acts as. Platforms map their own identity into this shape. */
export interface Account {
  readonly id: string
  readonly name: string
}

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
