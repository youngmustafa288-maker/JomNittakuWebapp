// Makes every centre logo fill its frame, whatever file was uploaded.
// Older uploads (and some new ones) have a lot of empty space or a plain
// box around the logo, so it shows up tiny. When a logo appears on the page
// this cleans it the same way uploads are cleaned (plain background made
// see-through, empty space trimmed) and swaps in the result.
// Old uploads are redrawn into the standard square (logo inside the inner
// circle), so they fit round and square frames. Never changes the saved file.
import { removePlainBackground, squareLogoCanvas, visibleBounds, LOGO_SIZE } from "./logo-cleanup.js";

const LOGO_SELECTOR = [
  ".login-logo-badge img",
  ".sidebar-brand-mark.has-logo img",
  ".centre-lock-modal img",
  ".link-page-photo.is-logo img",
  ".link-page-footer img",
  ".cob-logo img",
  ".dev-centre-logo-test img",
  ".dev-centre-logo-preview",
  ".onboarding-logo-frame img",
  "img[data-logo]"
].join(",");
const MAX_SIDE = 600;

// src -> { src } once ready (null = leave as is)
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

// Already in the standard shape: a square file with see-through corners
// and nothing touching the edges (what cleanLogoFile saves).
function isStandard(image) {
  if (image.width !== image.height) return false;
  const box = visibleBounds(image);
  return Boolean(box) && box.x > 0 && box.y > 0 && box.x + box.width < image.width && box.y + box.height < image.height;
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
    if (removePlainBackground(image)) ctx.putImageData(image, 0, 0);
    else if (isStandard(image)) return { src };
    const out = squareLogoCanvas(canvas, image, LOGO_SIZE);
    if (!out) return null;
    const result = out.toDataURL("image/png");
    outputs.add(result);
    return { src: result };
  } catch {
    return null; // Can't read it (e.g. blocked by the host): show it as uploaded.
  }
}

function apply(img, fit) {
  img.dataset.logoFit = "1";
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
