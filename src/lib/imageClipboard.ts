// Only intercept image-only transfers. In particular, never extract images
// out of a ProseMirror slice: it also carries marks, references and asset IDs.
export type ImageTransfer = { files: File[]; urls: string[] };
const imagePath = /\.(png|jpe?g|gif|webp|avif)$/i;
const imageMimeExtensions: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
};

export function imageExtensionForFile(file: Pick<File, "name" | "type">) {
  const type = file.type.toLowerCase();
  if (type.startsWith("image/")) return imageMimeExtensions[type] ?? null;
  const extension = file.name.match(imagePath)?.[1].toLowerCase();
  return extension === "jpeg" ? "jpg" : extension ?? null;
}

export function isEmbeddedImage(src: string) {
  return /^(?:data:|blob:|cid:|file:)/i.test(src);
}

export function isImageFile(file: File) {
  return file.type.startsWith("image/") || imagePath.test(file.name);
}

export function hasImageFile(transfer: DataTransfer) {
  // Dragover can expose MIME types before the actual files become readable.
  return Array.from(transfer.items ?? []).some(item => item.kind === "file" && item.type.startsWith("image/"))
    || Array.from(transfer.files).some(isImageFile);
}

function remoteImages(sources: string[], fromHtml: boolean): ImageTransfer | null {
  const urls: string[] = [];
  for (const source of sources) {
    let url: URL;
    try { url = new URL(source); } catch { return null; }
    if (!["https:", "http:"].includes(url.protocol) || url.hostname === "asset.localhost") return null;
    if (!fromHtml && !imagePath.test(url.pathname)) return null;
    urls.push(url.href);
  }
  return urls.length ? { files: [], urls } : null;
}

export function imageTransfer(transfer: DataTransfer | null): ImageTransfer | null {
  if (!transfer) return null;
  const html = transfer.getData("text/html");
  const files = Array.from(transfer.files).filter(isImageFile);
  if (html) {
    // Avoid parsing a second copy of a chapter on ordinary/internal paste.
    if (html.includes("data-pm-slice") || !/<img\b/i.test(html)) return null;
    // Inspect inert markup: reading the clipboard must not load its images.
    const template = document.createElement("template");
    template.innerHTML = html;
    const root = template.content;
    if (root.textContent?.trim() || root.querySelector("[data-story-image], [data-asset-id], hr")) return null;
    const images = Array.from(root.querySelectorAll("img"));
    if (!images.length) return null;
    // Keep inline data available if the accompanying file cannot be read.
    const sources = images.map(image => image.getAttribute("src")?.trim() ?? "");
    if (sources.some(isEmbeddedImage)) return null;
    // The file, HTML and URI list may describe the very same picture.
    // Use one representation, preserving every occurrence within it.
    if (files.length) return files.length === images.length ? { files, urls: [] } : null;
    return remoteImages(sources, true);
  }
  if (files.length) return { files, urls: [] };
  const uris = transfer.getData("text/uri-list").trim();
  if (!uris) return null;
  const plain = transfer.getData("text/plain").trim();
  if (plain && plain !== uris) return null;
  return remoteImages(uris.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#")), false);
}
