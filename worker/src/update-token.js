// Signed, email-bound update tokens for reminder subscribers.
//
// Tokens are stateless: `v1.<base64url(email)>.<base64url(HMAC-SHA256)>`. The
// HMAC key is the Worker secret UPDATE_TOKEN_SECRET, so only the Worker (and
// an operator running the backfill script with the same secret) can mint or
// verify a token. The token is deterministic per email, which lets reminder
// emails carry a stable link without server-side storage.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(text) {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text)) {
    return null;
  }
  const padded = text
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(text.length + ((4 - (text.length % 4)) % 4), "=");
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function hmacBytes(email, secret) {
  if (typeof secret !== "string" || secret === "") {
    throw new Error("update_token_secret_missing");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(email));
  return new Uint8Array(signature);
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidEmail(email) {
  return email.length >= 3 && email.length <= 254 && EMAIL_RE.test(email);
}

export async function signUpdateToken(email, secret) {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) {
    throw new Error("invalid_email");
  }
  const mac = await hmacBytes(normalized, secret);
  return `v1.${base64UrlEncode(encoder.encode(normalized))}.${base64UrlEncode(mac)}`;
}

// Returns the normalized email bound to a valid token, or null if the token is
// malformed, forged, or signed with a different secret.
export async function verifyUpdateToken(token, secret) {
  if (typeof token !== "string" || typeof secret !== "string" || secret === "") {
    return null;
  }
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return null;
  }
  const emailBytes = base64UrlDecode(parts[1]);
  const suppliedMac = base64UrlDecode(parts[2]);
  if (!emailBytes || !suppliedMac) {
    return null;
  }
  let email;
  try {
    email = decoder.decode(emailBytes);
  } catch {
    return null;
  }
  email = normalizeEmail(email);
  if (!isValidEmail(email)) {
    return null;
  }
  const expectedMac = await hmacBytes(email, secret);
  if (expectedMac.length !== suppliedMac.length) {
    return null;
  }
  let difference = 0;
  for (let index = 0; index < expectedMac.length; index += 1) {
    difference |= expectedMac[index] ^ suppliedMac[index];
  }
  return difference === 0 ? email : null;
}
