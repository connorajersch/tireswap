# TireSwap email reminders: copy and setup

## EmailOctopus setup

- List: TireSwap reminders
- From name: TireSwap
- From address: reminders@tireswap.app
- Reply-to: hello@tireswap.app
- Physical address for `{{SenderInfo}}`: TireSwap, 6-2160 Highway 7, Suite 627, Vaughan, ON L4K 1W6, Canada
- Double opt-in: on
- Custom fields: `SpringDate` (date), `FallDate` (date), `City` (text), `Province` (text), `SignupSource` (text), `NewsOffers` (text), `UpdateToken` (text)
- Template merge tags: `{{City}}`, `{{Province}}`, `{{SpringDate}}`, `{{FallDate}}`, `{{ConfirmURL}}`, `{{UpdateToken}}`, `{{UnsubscribeURL}}`, `{{SenderInfo}}`

EmailOctopus requires `{{SenderInfo}}` in every email. It pulls the mailing address from the account settings, so set that address once in EmailOctopus before sending a test.

The date fields are stored as `YYYY-MM-DD`. The templates below use the EmailOctopus date filter to show "April 25" instead of "2027-04-25". Test it with a seed contact before launch.

## 1. Double opt-in confirmation

Subject: Confirm your TireSwap reminders

Preheader: One click and we'll remind you before your next tire swap.

Body:

```text
Hi there,

You asked TireSwap to send you tire swap reminders. Click the link below to confirm your email. If you do not confirm, we won't send reminders.

Confirm your email:
{{ConfirmURL}}

You'll get at most two reminder emails a year, only for the seasons you selected. You can unsubscribe at any time.

If you didn't request this, ignore this email and you won't be subscribed.

TireSwap
{{SenderInfo}}
hello@tireswap.app
Unsubscribe: {{UnsubscribeURL}}
```

## 2. Signup confirmed

Sent once, right after someone confirms, so they can check their city and dates, or change them, without waiting for the first reminder.

Subject: Your TireSwap reminders are set

Preheader: Here's what we saved, and how to change it.

Body, as three elements in the drag and drop editor. Use Code elements for the parts with merge tags: pasting those into a text block led to a syntax error in the preview.

Text element:

```text
Hi there,

Your email is confirmed. We'll remind you about two weeks before each date below.
```

Code element:

```html
<div style="font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 20px; color: #555555; padding: 0 5px;">
City: {{City}}, {{Province}}<br>
Summer tires: {% if SpringDate is empty %}no reminder{% else %}around {{SpringDate|date("F j")}}{% endif %}<br>
Winter tires: {% if FallDate is empty %}no reminder{% else %}around {{FallDate|date("F j")}}{% endif %}
</div>
```

Code element:

```html
<div style="font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 20px; color: #555555; padding: 0 5px;">
If you move or want different dates, use this link any time:<br>
<a href="https://tireswap.app/update#token={{UpdateToken}}" style="color: #555555;">Update your reminder</a><br><br>
The link is personal to you, so please don't forward it.<br><br>
TireSwap<br>
<a href="mailto:hello@tireswap.app" style="color: #555555;">hello@tireswap.app</a>
</div>
```

Footer: `{{SenderInfo}}`, an unsubscribe link to `{{UnsubscribeURL}}`, and on the free plan the `{{RewardsURL}}` link.

Automation setup in EmailOctopus:

1. In the list's Fields tab, check that `City`, `Province`, `SpringDate`, `FallDate` and `UpdateToken` exist with exactly these merge tags. The `/update` page also needs both `City` and `Province` to recognize the saved city.
2. Automations -> Create -> Start from scratch. Name it `Signup confirmed` and pick the TireSwap reminders list.
3. Leave "Allow contacts to repeat" off, and turn open and click tracking off. Click tracking would send the personal update link through EmailOctopus's redirect.
4. Trigger: Contact added, without imported contacts.
5. Add one Send email step with no wait before it, using the copy above. Keep the `{% if %}` checks: a season the subscriber did not choose is blank, and a blank date can print as today.
6. Preview it as a real contact, then start the automation and sign up with a new address for one season only. Nothing but the double opt-in email should arrive before confirming, and this email should arrive after. Open the update link and check that the city and date load.

The free plan allows three automations, and this is the third. The trigger only covers people added after the automation starts, so existing subscribers do not receive this email.

## 3. Spring reminder

Subject: Your spring tire swap is about 2 weeks away

Preheader: Your typical spring swap date in {{City}} is around {{SpringDate|date("F j")}}. Time to book.

Body:

```text
Hi there,

You asked TireSwap to remind you before your spring tire swap.

For {{City|default("your area")}}, the typical date to switch to summer tires is around {{SpringDate|date("F j")}}. Shops fill up, so it's worth booking early if you haven't already.

Check your current dates:
https://tireswap.app/

If you've moved or want different dates, update your reminder here:
https://tireswap.app/update#token={{UpdateToken}}

TireSwap
{{SenderInfo}}
hello@tireswap.app
You're receiving this because you asked for TireSwap reminders.
Unsubscribe: {{UnsubscribeURL}}
```

## 4. Fall reminder

Subject: Your fall tire swap is about 2 weeks away

Preheader: Your typical fall swap date in {{City}} is around {{FallDate|date("F j")}}. Time to book.

Body:

```text
Hi there,

You asked TireSwap to remind you before your fall tire swap.

For {{City|default("your area")}}, the typical date to switch to winter tires is around {{FallDate|date("F j")}}. Shops fill up, so it's worth booking early if you haven't already.

Check your current dates:
https://tireswap.app/

If you've moved or want different dates, update your reminder here:
https://tireswap.app/update#token={{UpdateToken}}

TireSwap
{{SenderInfo}}
hello@tireswap.app
You're receiving this because you asked for TireSwap reminders.
Unsubscribe: {{UnsubscribeURL}}
```

## Notes

- Create the Worker secret `UPDATE_TOKEN_SECRET` (any long random string, for example
  `openssl rand -base64 48`) before deploying the Worker. It signs the email-bound update
  tokens used by the `/update` page. The token payload is the EmailOctopus contact id
  (MD5 of the lowercase email), not the email address itself, and reminder links must put
  it in the URL fragment (`#token=...`) rather than the query string. Changing the secret
  invalidates every old update link.
- The `UpdateToken` custom field stores `v2.<contactId>.<signature>`. Legacy `v1` tokens
  that embedded a base64url email address are rejected, so re-run the backfill after
  deploying the token format change to refresh existing subscribers' links.
- Create the `UpdateToken` text custom field in the TireSwap reminders list before
  deploying the Worker change. New signups get an `UpdateToken` automatically. After the
  field exists, run `cd worker && EMAILOCTOPUS_API_KEY=... UPDATE_TOKEN_SECRET=... node
  scripts/backfill-update-tokens.mjs` once to fill it in for existing confirmed
  subscribers; use `--dry-run` first to preview. Reminder emails sent before the backfill
  will not include a working update link.
- The public `/subscribe` form stays non-mutating for existing contacts: EmailOctopus
  returns 409 and the Worker returns the same `confirmation_sent` response so the endpoint
  cannot be used to probe list membership or overwrite someone else's reminders. Existing
  subscribers update through the signed link in their signup confirmed or reminder email,
  which only changes `City`, `Province`, `SpringDate`, and `FallDate` and never changes status.
- The update link is deterministic per email and has no expiry so it still works whenever
  a subscriber opens an old reminder. Treat it as sensitive as an unsubscribe link; do
  not post it publicly. The `/update` page reads the token from the URL fragment and
  removes the fragment with `history.replaceState`; Umami analytics is not loaded on
  `/update` and is configured with `data-exclude-hash="true"` for the rest of the site.
- EmailOctopus Pro's `{{ProfileURL}}` subscriber profile page is an alternative if you
  are on a Pro plan and make the City, Province, and date fields editable there. The
  signed update link above works without a Pro plan and is the default path.
- Besides the signup confirmed automation, create two reminder automations in EmailOctopus: one with the `SpringDate` anniversary trigger, one with the `FallDate` anniversary trigger. Both should fire 14 days before the date and repeat yearly.
- Send only to confirmed subscribers. Pending contacts must not enter any automation.
- Use a fresh email address for each confirmation test. EmailOctopus rate-limits repeated confirmation sends to the same address.
- Leave sponsor or offer content out of reminder emails at launch. If you add it later, send only to the separate news and offers opt-in and label it clearly.
- `{{SenderInfo}}` must contain the TireSwap mailing address. Do not replace it with a custom address in individual templates.
- If the `date("F j")` filter does not render correctly in the editor, test with a seed contact and fall back to a text display field for the date.
