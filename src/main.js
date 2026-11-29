import "./polyfills.js";
import "./styles.css";
import "./certificate-studio.css";
import "./certificate-editor.css";
import "./report-template-picker.css";
import "./coach-onboarding.css";
import "./redesign.css";
import { initApp } from "./legacy-app.js";
import { startLogoFit } from "./logo-fit.js";

// Styles are loaded by now (imported above), so show the page.
document.documentElement.classList.add("styles-ready");

const root = document.querySelector("#app");
root.classList.add("app-shell");
startLogoFit(document.body);
root.innerHTML = '<div class="app-loading" role="status" aria-live="polite">Loading…</div>';

const runtimeConfig = window.__APP_CONFIG__ || {
  supabaseUrl: "https://vjhjvcvmtfpkoyjxfmxu.supabase.co",
  supabaseKey: "sb_publishable_-4RCnrND3IuzVIKrYNv63w_5c4xR1YK"
};

initApp({
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL || runtimeConfig.supabaseUrl,
  supabaseKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || runtimeConfig.supabaseKey,
  // Keep the cache key in sync with the current Certificate Template.jpg asset.
  reportTemplateSrc: "/Certificate%20Template.jpg?v=4",
  reportTemplateLayerRoot: "/certificate-layers"
});
