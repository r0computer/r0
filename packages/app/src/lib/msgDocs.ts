// U-manyfiles: the documents of one message. The first one stays in `doc` (as in every chat stored before), the others
// are in `docs`, so older chats, backups and synced copies read as they always did.
export interface MsgDoc { name: string; chars: number; text: string; pages?: number; /** only the first part of the file was read */ truncated?: boolean }
/** Documents one message can hold. */
export const MAX_DOCS = 5;

export const docsOf = <D>(m: { doc?: D; docs?: D[] }): D[] => (m.doc ? [m.doc, ...(m.docs ?? [])] : []);

/** U-manyimages: the pictures of one message, kept the same way (`image`, then `images`). */
export const imagesOf = <I>(m: { image?: I; images?: I[] }): I[] => (m.image ? [m.image, ...(m.images ?? [])] : []);
export function imageFields<I>([image, ...images]: I[]): { image?: I; images?: I[] } {
  return { ...(image ? { image } : {}), ...(images.length ? { images } : {}) };
}

/** The message fields for these documents. */
export function docFields(list: { name: string; text: string; pages?: number; truncated?: boolean }[]): { doc?: MsgDoc; docs?: MsgDoc[] } {
  const [doc, ...docs] = list.map((d): MsgDoc => ({ name: d.name, chars: d.text.length, text: d.text, ...(d.pages !== undefined ? { pages: d.pages } : {}), ...(d.truncated ? { truncated: true } : {}) }));
  return { ...(doc ? { doc } : {}), ...(docs.length ? { docs } : {}) };
}

/** "a.pdf", "a.pdf and b.txt", "a.pdf, b.txt and 2 more" */
export function nameList(names: string[]): string {
  if (names.length < 2) return names[0] ?? '';
  return names.length === 2 ? `${names[0]} and ${names[1]}` : names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}
