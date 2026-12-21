import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { imageExtensionForFile, isEmbeddedImage, isImageFile } from "./imageClipboard";
import type { ImportedImage } from "./project-api";

type ReadPicture = (source: File | string) => Promise<ImagePayload | null>;
export type ClipboardImage =
  | { kind: "project"; projectId: string; assetId: string }
  | { kind: "embedded"; src: string; files: () => Promise<File[]>; read?: ReadPicture };
type LocalImage = Pick<ImportedImage, "assetId" | "src">;
export type ImportClipboardImages = (images: ClipboardImage[]) => Promise<(LocalImage | null)[] | null>;

function localPath(src: string) {
  if (!/^(?:asset:|https?:\/\/asset\.localhost\.?(?=[:/]|$)|loreweave-asset:)/i.test(src)) return;
  // Older clipboard HTML lacked a project tag. Extract IDs only, never
  // forward a filesystem path to the native file picker command.
  let path = "";
  try { path = decodeURIComponent(new URL(src).pathname).replaceAll("\\", "/"); } catch { /* unsupported URL */ }
  const match = path.match(/\/([\w-]+)\/assets\/([^/]+)\.(?:png|jpe?g|gif|webp|avif)$/i);
  return { projectId: match?.[1], assetId: match?.[2] };
}

// A pasted fragment can combine several projects, even with identical asset
// IDs. Match each image to its own metadata without loading the HTML.
function imageOwners(html: string) {
  const owners = new Map<string, string>();
  if (!html.includes("data-loreweave-project")) return owners;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const img of template.content.querySelectorAll("img[data-asset-id][data-loreweave-project]")) {
    const src = img.getAttribute("src")?.trim();
    if (src) owners.set(img.getAttribute("data-asset-id") + ":" + src, img.getAttribute("data-loreweave-project")!);
  }
  return owners;
}

// Only successfully decoded images can contradict an assignment. A damaged
// occurrence must never replace a usable reference for the next occurrence.
async function verifyLayout(order: string[], files: File[], read: ReadPicture) {
  // Without a browser decoder only the native import can validate the file.
  if (typeof createImageBitmap !== "function") return "unknown";
  const references = new Map<string, ImagePayload>();
  let confirmed = false;
  for (const [index, file] of files.entries()) {
    const src = order[index];
    if (!isEmbeddedImage(src)) continue;
    const picture = await read(file);
    if (!picture) continue;
    const expected = references.get(src) ?? await read(src);
    if (!expected) {
      references.set(src, picture);
      continue;
    }
    const { bytes } = picture;
    if (bytes.length !== expected.bytes.length || !bytes.every((value, i) => value === expected.bytes[i])) return "mismatch";
    confirmed = true;
  }
  return confirmed ? "match" : "unknown";
}

async function matchAttachments(sources: string[], files: File[], inspect: ReadPicture) {
  const matches = new Map<string, File[]>();
  const embedded = sources.filter(isEmbeddedImage);
  if (!embedded.length) return matches;
  const temporary = embedded.filter(src => !/^data:/i.test(src));
  // Some clipboard providers include files for ordinary URLs as well.
  // Each layout can supply one file per occurrence or one per source.
  const layouts = [sources, embedded, temporary].flatMap(items => [items, [...new Set(items)]]);
  // Keep unreadable or unsupported entries in their slots. Filtering them
  // first could silently shift a later file onto the preceding picture.
  if (!layouts.some(items => items.length === files.length)) {
    files = files.filter(isImageFile);
  }
  let orders: string[][] = [];
  for (const items of layouts) {
    if (items.length !== files.length) continue;
    if (!orders.some(other => items.every((src, i) => src === other[i]))) orders.push(items);
  }
  if (!orders.length) return matches;
  if (orders.length > 1) {
    const confirmed: string[][] = [], unknown: string[][] = [];
    for (const order of orders) {
      const result = await verifyLayout(order, files, inspect);
      if (result === "match") confirmed.push(order);
      if (result === "unknown") unknown.push(order);
    }
    orders = confirmed.length ? confirmed : unknown;
    if (!orders.length) return matches;
  }
  for (const [index, file] of files.entries()) {
    // If evidence is inconclusive, use only undisputed slots. Inline data
    // and accessible Blob URLs remain available to their original nodes.
    const src = orders[0][index];
    if (!orders.every(order => order[index] === src)) continue;
    if (!isEmbeddedImage(src) || !isImageFile(file)) continue;
    const candidates = matches.get(src) ?? [];
    candidates.push(file);
    matches.set(src, candidates);
  }
  return matches;
}

export function prepareRichPaste(slice: Slice, transfer: DataTransfer | null, projectId: string) {
  const images: PMNode[] = [];
  slice.content.descendants(node => {
    if (node.type.name === "image") images.push(node);
  });
  if (!images.length) return null;
  const sources = images.map(node => String(node.attrs.src ?? "").trim());
  // Read file handles synchronously while the clipboard is still available.
  const files = Array.from(transfer?.files ?? []);
  // Reuse the exact bytes inspected during this paste, even if a Blob URL
  // expires or clipboard access ends before the import reaches that slot.
  const inspected = new Map<File | string, ImagePayload | null>();
  const inspect: ReadPicture = async source => {
    if (!inspected.has(source)) inspected.set(source, await readPicture(source));
    return inspected.get(source)!;
  };
  const read: ReadPicture = async source => {
    const data = inspected.get(source);
    inspected.delete(source);
    return data === undefined ? readPicture(source) : data;
  };
  // Defer I/O until the import has captured the originating editor session.
  let attachments: Promise<Map<string, File[]>> | undefined;
  async function filesFor(src: string) {
    if (!files.length) return [];
    attachments ??= matchAttachments(sources, files, inspect);
    return (await attachments).get(src) ?? [];
  }
  const requests: ClipboardImage[] = [];
  const byKey = new Map<string, number>();
  const indexes = new Map<PMNode, number>();
  let owners: Map<string, string> | undefined;
  function request(node: PMNode, key: string, source: ClipboardImage) {
    let index = byKey.get(key);
    if (index === undefined) {
      index = requests.length;
      byKey.set(key, index);
      requests.push(source);
    }
    indexes.set(node, index);
  }
  images.forEach((node, index) => {
    const src = sources[index];
    if (isEmbeddedImage(src)) {
      request(node, src, { kind: "embedded", src, files: () => filesFor(src), read });
      return;
    }
    const path = localPath(src);
    if (!node.attrs.assetId && !path) return;
    const id = node.attrs.assetId || path?.assetId || "";
    if (!path?.projectId) owners ??= imageOwners(transfer?.getData("text/html") ?? "");
    const from = path?.projectId || owners?.get(id + ":" + src) || "";
    if (from === projectId && node.attrs.assetId) return;
    request(node, from + "/" + id, { kind: "project", projectId: from, assetId: id });
  });
  if (!requests.length) return null;

  return async (load: ImportClipboardImages): Promise<Slice | []> => {
    const assets = await load(requests);
    if (!assets) return [];
    // Never replace an existing selection with just a failed image.
    if (!slice.content.textBetween(0, slice.content.size).trim() && assets.every(a => !a)) {
      let otherContent = false;
      slice.content.descendants(n => { if (n.isAtom && !indexes.has(n)) otherContent = true; });
      if (!otherContent) return [];
    }
    const rewrite = (content: Fragment): Fragment => {
      const out: PMNode[] = [];
      content.forEach(node => {
        const index = indexes.get(node);
        if (index === undefined) {
          out.push(node.isLeaf ? node : node.copy(rewrite(node.content)));
          return;
        }
        const asset = assets[index];
        if (asset) {
          out.push(node.type.create({ ...node.attrs, src: asset.src, assetId: asset.assetId }, null, node.marks));
        } else {
          const schema = node.type.schema;
          out.push(schema.nodes.paragraph.create(null, schema.text("〔图片未导入〕")));
        }
      });
      return Fragment.fromArray(out);
    };
    return new Slice(rewrite(slice.content), slice.openStart, slice.openEnd);
  };
}

const maxBytes = 20 * 1024 * 1024;

async function readImageBlob(blob: Blob, name = "") {
  const extension = imageExtensionForFile({ type: blob.type, name });
  if (!extension) throw Error("不支持的图片格式");
  if (!blob.size || blob.size > maxBytes) throw Error("图片为空或超过 20 MB");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length !== blob.size) throw Error("图片读取不完整");
  return { bytes, extension };
}

function inlineData(src: string) {
  const prefix = /^data:(image\/[^;,]+)(?:;charset=[^;,]+)?;base64,/i.exec(src);
  const extension = prefix && imageExtensionForFile({ name: "", type: prefix[1] });
  if (!prefix || !extension) throw Error("不支持的剪贴板图片");
  const encoded = src.slice(prefix[0].length).replace(/\s+/g, "");
  if (encoded.length > Math.ceil(maxBytes / 3) * 4) throw Error("图片不能超过 20 MB");
  const raw = atob(encoded);
  if (!raw.length || raw.length > maxBytes) throw Error("图片数据无效");
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
  return { bytes, extension };
}

type ImagePayload = Awaited<ReturnType<typeof readImageBlob>>;

async function checkPixels({ bytes, extension }: ImagePayload) {
  // A PNG needs the complete signature and IHDR before any pixel data.
  if (extension === "png" && bytes.length < 33) throw Error("PNG 文件不完整");
  // On older webviews without a bitmap API the native decoder still checks
  // the data before saving, and can request the same fallback below.
  if (typeof createImageBitmap !== "function") return;
  const type = "image/" + (extension === "jpg" ? "jpeg" : extension);
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  bitmap.close();
}

export async function readClipboardFile(file: File) {
  const data = await readImageBlob(file, file.name);
  await checkPixels(data);
  return data;
}

const readPicture: ReadPicture = async source => {
  try {
    if (typeof source !== "string") return await readClipboardFile(source);
    let data: ImagePayload;
    if (/^blob:/i.test(source)) {
      const response = await fetch(source);
      if (!response.ok) return null;
      data = await readImageBlob(await response.blob());
    } else if (/^data:/i.test(source)) data = inlineData(source);
    else return null;
    await checkPixels(data);
    return data;
  } catch {
    return null;
  }
};

export async function importEmbeddedImage<T>(
  image: Extract<ClipboardImage, { kind: "embedded" }>,
  save: (data: ImagePayload) => Promise<T>,
) {
  const files = await image.files();
  const read = image.read ?? readPicture;
  for (const source of [...files, image.src]) {
    const data = await read(source);
    if (!data) continue;
    try {
      return await save(data);
    } catch (error) {
      // Browser decoders may tolerate incomplete files. Only a decoding
      // failure should retry a different source, never a failed disk write.
      const message = error instanceof Error ? error.message : String(error);
      if (!message.startsWith("IMAGE_DECODE_FAILED:")) throw error;
    }
  }
  throw Error("图片未导入");
}
