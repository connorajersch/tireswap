// Signed, email-bound update tokens for reminder subscribers.
//
// Tokens are stateless: `v2.<contactId>.<base64url(HMAC-SHA256(contactId))>`.
// contactId is the EmailOctopus contact id, the lowercase hex MD5 of the
// normalized email address. The token does not contain the email address
// itself: the Worker looks up the contact by id and reads `email_address` from
// EmailOctopus. The HMAC key is the Worker secret UPDATE_TOKEN_SECRET, so only
// the Worker (and an operator running the backfill script with the same secret)
// can mint or verify a token. The token is deterministic per email, which lets
// reminder emails carry a stable link without server-side storage.

import { md5Hex } from "./md5.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTACT_ID_RE = /^[0-9a-f]{32}$/;
const encoder = new TextEncoder();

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

async function hmacBytes(payload, secret) {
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
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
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
  const contactId = md5Hex(normalized);
  const mac = await hmacBytes(contactId, secret);
  return `v2.${contactId}.${base64UrlEncode(mac)}`;
}

// Returns the EmailOctopus contact id bound to a valid token, or null if the
// token is malformed, a legacy v1 email-bearing token, forged, or signed with a
// different secret.
export async function verifyUpdateToken(token, secret) {
  if (typeof token !== "string" || typeof secret !== "string" || secret === "") {
    return null;
  }
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "v2") {
    return null;
  }
  const contactId = parts[1];
  if (!CONTACT_ID_RE.test(contactId)) {
    return null;
  }
  const suppliedMac = base64UrlDecode(parts[2]);
  if (!suppliedMac) {
    return null;
  }
  const expectedMac = await hmacBytes(contactId, secret);
  if (expectedMac.length !== suppliedMac.length) {
    return null;
  }
  let difference = 0;
  for (let index = 0; index < expectedMac.length; index += 1) {
    difference |= expectedMac[index] ^ suppliedMac[index];
  }
  return difference === 0 ? contactId : null;
}
