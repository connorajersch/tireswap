#!/usr/bin/env node
// Backfills the UpdateToken custom field for existing subscribers so reminder
// emails can link to https://tireswap.app/update#token={{UpdateToken}}.
//
// Required environment variables (same values as the Worker):
//   EMAILOCTOPUS_API_KEY
//   UPDATE_TOKEN_SECRET
// Optional:
//   EMAILOCTOPUS_LIST_ID / EMAILOCTOPUS_LIST_NAME / EMAILOCTOPUS_API_BASE
//
// Run with `--dry-run` to print which contacts would be updated.

import { md5Hex } from "../src/md5.js";
import { signUpdateToken } from "../src/update-token.js";

const apiKey = process.env.EMAILOCTOPUS_API_KEY;
const secret = process.env.UPDATE_TOKEN_SECRET;
const base = (process.env.EMAILOCTOPUS_API_BASE || "https://api.emailoctopus.com").replace(
  /\/+$/,
  "",
);
const dryRun = process.argv.includes("--dry-run");

if (!apiKey || !secret) {
  console.error("Set EMAILOCTOPUS_API_KEY and UPDATE_TOKEN_SECRET before running.");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${apiKey}`,
  "Content-Type": "application/json",
  Accept: "application/json",
};

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { headers, ...init });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`${init.method || "GET"} ${path} -> ${response.status} ${detail.slice(0, 300)}`);
  }
  return response.status === 204 ? null : response.json().catch(() => null);
}

async function resolveListId() {
  if (process.env.EMAILOCTOPUS_LIST_ID) return process.env.EMAILOCTOPUS_LIST_ID;
  const wanted = (process.env.EMAILOCTOPUS_LIST_NAME || "TireSwap reminders")
    .trim()
    .toLowerCase();
  const data = await api("/lists");
  const lists = Array.isArray(data?.data) ? data.data : [];
  const list =
    lists.find((item) => String(item.name ?? "").trim().toLowerCase() === wanted) ||
    (lists.length === 1 ? lists[0] : null);
  if (!list) throw new Error("Could not find the TireSwap reminders list");
  return list.id;
}

async function main() {
  const listId = await resolveListId();
  let cursor = "";
  let scanned = 0;
  let updated = 0;
  let skipped = 0;
  for (let page = 0; page < 1000; page += 1) {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("starting_after", cursor);
    const data = await api(`/lists/${encodeURIComponent(listId)}/contacts?${query}`);
    const contacts = Array.isArray(data?.data) ? data.data : [];
    for (const contact of contacts) {
      scanned += 1;
      if (contact.status !== "subscribed" || !contact.email_address) {
        skipped += 1;
        continue;
      }
      const token = await signUpdateToken(contact.email_address, secret);
      if (contact.fields?.UpdateToken === token) {
        skipped += 1;
        continue;
      }
      if (dryRun) {
        console.log(`would update ${contact.email_address}`);
      } else {
        const contactId = contact.id || md5Hex(contact.email_address.trim().toLowerCase());
        await api(`/lists/${encodeURIComponent(listId)}/contacts/${encodeURIComponent(contactId)}`, {
          method: "PUT",
          body: JSON.stringify({ fields: { UpdateToken: token } }),
        });
        console.log(`updated ${contact.email_address}`);
      }
      updated += 1;
    }
    const next = data?.paging?.next;
    if (!next || (!next.starting_after && !next.url)) break;
    if (next.starting_after) {
      cursor = next.starting_after;
    } else {
      const url = new URL(next.url, base);
      cursor = url.searchParams.get("starting_after") || "";
    }
    if (!cursor) break;
  }
  console.log(`Scanned ${scanned} contacts: ${updated} updated, ${skipped} skipped.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
