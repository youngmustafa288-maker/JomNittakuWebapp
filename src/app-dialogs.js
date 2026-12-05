// In-app messages instead of the browser's own pop-ups (alert/confirm).
// They live outside #app, so a redraw of the page never removes them.

function escapeText(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}

let noticeTimer = null;

// A short message at the top of the screen. Goes away by itself.
export function appNotice(message, { tone = "info", seconds } = {}) {
  const text = String(message ?? "").trim();
  if (!text) return;
  let box = document.getElementById("appNotice");
  if (!box) {
    box = document.createElement("div");
    box.id = "appNotice";
    box.className = "app-notice";
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    document.body.appendChild(box);
  }
  const isError = tone === "error" || /\b(unable|couldn't|could not|failed|error|not allowed|invalid|required|missing)\b/i.test(text);
  box.className = `app-notice ${isError ? "is-error" : ""}`;
  box.innerHTML = `<span class="app-notice-text">${escapeText(text)}</span><button type="button" class="app-notice-close" aria-label="Close">×</button>`;
  box.querySelector(".app-notice-close").addEventListener("click", () => hide());
  requestAnimationFrame(() => box.classList.add("is-open"));
  clearTimeout(noticeTimer);
  const wait = (seconds ?? Math.min(9, Math.max(4, text.length / 18))) * 1000;
  noticeTimer = setTimeout(hide, wait);
  function hide() {
    box.classList.remove("is-open");
  }
}

// A yes/no question inside the app. Resolves true when confirmed.
export function appConfirm({ title = "Are you sure?", message = "", confirmText = "OK", cancelText = "Cancel", danger = false } = {}) {
  return new Promise(resolve => {
    const previousFocus = document.activeElement;
    const layer = document.createElement("div");
    layer.className = "app-dialog-layer";
    layer.innerHTML = `<div class="app-dialog" role="alertdialog" aria-modal="true" aria-labelledby="appDialogTitle" aria-describedby="appDialogText">
      <h2 id="appDialogTitle">${escapeText(title)}</h2>
      ${message ? `<p id="appDialogText">${escapeText(message)}</p>` : ""}
      <div class="app-dialog-actions">
        <button type="button" class="secondary-btn" data-answer="no">${escapeText(cancelText)}</button>
        <button type="button" class="primary-btn ${danger ? "is-danger" : ""}" data-answer="yes">${escapeText(confirmText)}</button>
      </div>
    </div>`;
    const finish = answer => {
      document.removeEventListener("keydown", onKey, true);
      layer.classList.remove("is-open");
      setTimeout(() => layer.remove(), 160);
      previousFocus?.focus?.();
      resolve(answer);
    };
    const onKey = event => {
      if (event.key === "Escape") { event.preventDefault(); finish(false); }
      if (event.key === "Tab") {
        const buttons = [...layer.querySelectorAll("button")];
        const index = buttons.indexOf(document.activeElement);
        event.preventDefault();
        buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
      }
    };
    layer.addEventListener("click", event => {
      const button = event.target.closest("[data-answer]");
      if (button) return finish(button.dataset.answer === "yes");
      if (event.target === layer) finish(false);
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(layer);
    requestAnimationFrame(() => {
      layer.classList.add("is-open");
      layer.querySelector(danger ? '[data-answer="no"]' : '[data-answer="yes"]').focus();
    });
  });
}
