// Makes every centre logo fill its frame, whatever file was uploaded.
// Older uploads (and some new ones) have a lot of empty space or a plain
// box around the logo, so it shows up tiny. When a logo appears on the page
// this cleans it the same way uploads are cleaned (plain background made
// see-through, empty space trimmed) and swaps in the result.
// It also marks the logo as "round" or "square" so circular frames can
// size it without cutting off corners. Never changes the saved file.
import { removePlainBackground, visibleBounds } from "./logo-cleanup.js";

const LOGO_SELECTOR = [
  ".login-logo-badge img",
  ".sidebar-brand-mark.has-logo img",
  ".centre-lock-modal img",
  ".link-page-photo.is-logo img",
  ".link-page-footer img",
  ".cob-logo img",
  "img[data-logo]"
].join(",");
const MAX_SIDE = 600;

// src -> { src, shape } once ready (null = leave as is)
const done = new Map();
const pending = new Map();
const outputs = new Set();

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:")) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("logo failed to load"));
    img.src = src;
  });
}

// Round logos have see-through corners.
function shapeOf({ data, width, height }) {
  const size = Math.max(1, Math.round(Math.min(width, height) * 0.08));
  let clear = 0, total = 0;
  const corners = [[0, 0], [width - size, 0], [0, height - size], [width - size, height - size]];
  for (const [cx, cy] of corners) {
    for (let y = cy; y < cy + size; y += 1) {
      for (let x = cx; x < cx + size; x += 1) {
        total += 1;
        if (data[(y * width + x) * 4 + 3] < 40) clear += 1;
      }
    }
  }
  return total && clear / total > 0.8 ? "round" : "square";
}

async function process(src) {
  try {
    const img = await loadImage(src);
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, width, height);
    const image = ctx.getImageData(0, 0, width, height); // throws if the host blocks reading
    const changed = removePlainBackground(image);
    const box = visibleBounds(image);
    if (!box) return null;
    ctx.putImageData(image, 0, 0);
    const out = document.createElement("canvas");
    out.width = box.width; out.height = box.height;
    const outCtx = out.getContext("2d", { willReadFrequently: true });
    outCtx.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
    const shape = shapeOf(outCtx.getImageData(0, 0, box.width, box.height));
    const trims = box.width < width * 0.97 || box.height < height * 0.97;
    if (!changed && !trims) return { src, shape };
    const result = out.toDataURL("image/png");
    outputs.add(result);
    return { src: result, shape };
  } catch {
    return null; // Can't read it (e.g. blocked by the host): show it as uploaded.
  }
}

function apply(img, fit) {
  img.dataset.logoShape = fit.shape;
  if (img.getAttribute("src") !== fit.src) img.setAttribute("src", fit.src);
}

function fitLogo(img) {
  const src = img.getAttribute("src") || "";
  if (!src || outputs.has(src) || /\.svg(\?|$)/i.test(src)) return;
  if (done.has(src)) {
    const fit = done.get(src);
    if (fit) apply(img, fit);
    return;
  }
  if (!pending.has(src)) {
    pending.set(src, process(src).then(fit => { done.set(src, fit); pending.delete(src); return fit; }));
  }
  pending.get(src).then(fit => {
    if (fit && img.isConnected && img.getAttribute("src") === src) apply(img, fit);
  });
}

function scan(root) {
  if (root.nodeType !== 1) return;
  if (root.matches?.(LOGO_SELECTOR)) fitLogo(root);
  root.querySelectorAll?.(LOGO_SELECTOR).forEach(fitLogo);
}

export function startLogoFit(root = document.body) {
  if (typeof MutationObserver === "undefined" || !root) return;
  scan(root);
  // Runs before the browser paints, so a logo seen before is swapped with
  // no flicker when the page re-renders.
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") scan(record.target);
      else record.addedNodes.forEach(scan);
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
}
