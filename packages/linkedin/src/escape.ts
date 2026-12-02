/** LinkedIn "little text" treats these characters as markup. User text must not trigger it. */
export const escapeLittleText = (text: string): string =>
  text.replace(/[\\|{}@[\]()<>#*_~]/g, "\\$&")
