// Shows an image saved in a coach's own Google Drive (student photos and
// certificate images). Links are made by google-drive-oauth and signed, so a
// link only opens the one file it was made for. Images can't be listed or
// guessed from here.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const baseHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cross-Origin-Resource-Policy": "cross-origin",
};
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function mediaSignature(coachId: string, fileId: string, secret: string) {
  const keyBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`drive-media|${secret}`)));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${coachId}.${fileId}`)));
  return base64Url(signature).slice(0, 32);
}

function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function decryptRefreshToken(sealed: string, encryptionKey: string) {
  const [ivValue, payloadValue] = String(sealed || "").split(".");
  if (!ivValue || !payloadValue) throw new Error("Stored Drive token is invalid");
  const keyBytes = Uint8Array.from(atob(encryptionKey), character => character.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
  const iv = Uint8Array.from(atob(ivValue), character => character.charCodeAt(0));
  const payload = Uint8Array.from(atob(payloadValue), character => character.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cryptoKey, payload));
}

async function accessToken(coachId: string, secret: string) {
  const cached = tokenCache.get(coachId);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const { data: connection, error } = await admin.from("coach_drive_connections")
    .select("encrypted_refresh_token,status").eq("coach_id", coachId).eq("status", "connected").maybeSingle();
  if (error || !connection?.encrypted_refresh_token) throw new Error("not connected");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: await decryptRefreshToken(connection.encrypted_refresh_token, secret),
      client_id: Deno.env.get("GOOGLE_CLIENT_ID") || "",
      client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET") || "",
      grant_type: "refresh_token",
    }),
  });
  const tokens = await response.json();
  if (!response.ok || !tokens.access_token) throw new Error("token refresh failed");
  tokenCache.set(coachId, { token: tokens.access_token, expiresAt: Date.now() + (Number(tokens.expires_in) || 3000) * 1000 });
  return tokens.access_token as string;
}

const notFound = () => new Response("Not found", { status: 404, headers: { ...baseHeaders, "cache-control": "no-store" } });

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: baseHeaders });
  if (request.method !== "GET") return new Response("Use GET", { status: 405, headers: baseHeaders });
  const url = new URL(request.url);
  const coachId = url.searchParams.get("c") || "";
  const fileId = url.searchParams.get("f") || "";
  const signature = url.searchParams.get("s") || "";
  const secret = Deno.env.get("DRIVE_TOKEN_ENCRYPTION_KEY") || "";
  if (!secret || !/^[0-9a-f-]{36}$/i.test(coachId) || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) return notFound();
  if (!sameText(signature, await mediaSignature(coachId, fileId, secret))) return notFound();
  try {
    const token = await accessToken(coachId, secret);
    const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const type = (response.headers.get("content-type") || "").split(";")[0].trim();
    if (!response.ok || !IMAGE_TYPES.has(type)) return notFound();
    return new Response(response.body, {
      headers: {
        ...baseHeaders,
        "content-type": type,
        // A Drive file id never changes its picture: a new upload gets a new id.
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return notFound();
  }
});
