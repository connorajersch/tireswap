# TireSwap email reminders: copy and setup

## EmailOctopus setup

- List: TireSwap reminders
- From name: TireSwap
- From address: reminders@tireswap.app
- Reply-to: hello@tireswap.app
- Physical address for `{{SenderInfo}}`: TireSwap, 6-2160 Highway 7, Suite 627, Vaughan, ON L4K 1W6, Canada
- Double opt-in: on
- Custom fields: `SpringDate` (date), `FallDate` (date), `City` (text), `Province` (text), `SignupSource` (text)
- Template merge tags: `{{City}}`, `{{Province}}`, `{{SpringDate}}`, `{{FallDate}}`, `{{ConfirmURL}}`, `{{UnsubscribeURL}}`, `{{SenderInfo}}`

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

## 2. Spring reminder

Subject: Your spring tire swap is about 2 weeks away

Preheader: Your typical spring swap date in {{City}} is around {{SpringDate|date("F j")}}. Time to book.

Body:

```text
Hi there,

You asked TireSwap to remind you before your spring tire swap.

For {{City|default("your area")}}, the typical date to switch to summer tires is around {{SpringDate|date("F j")}}. Shops fill up, so it's worth booking early if you haven't already.

Check your current dates:
https://tireswap.app/

If you've moved, search your new city on TireSwap to update your reminder.

TireSwap
{{SenderInfo}}
hello@tireswap.app
You're receiving this because you asked for TireSwap reminders.
Unsubscribe: {{UnsubscribeURL}}
```

## 3. Fall reminder

Subject: Your fall tire swap is about 2 weeks away

Preheader: Your typical fall swap date in {{City}} is around {{FallDate|date("F j")}}. Time to book.

Body:

```text
Hi there,

You asked TireSwap to remind you before your fall tire swap.

For {{City|default("your area")}}, the typical date to switch to winter tires is around {{FallDate|date("F j")}}. Shops fill up, so it's worth booking early if you haven't already.

Check your current dates:
https://tireswap.app/

If you've moved, search your new city on TireSwap to update your reminder.

TireSwap
{{SenderInfo}}
hello@tireswap.app
You're receiving this because you asked for TireSwap reminders.
Unsubscribe: {{UnsubscribeURL}}
```

## Notes

- Create two automations in EmailOctopus: one with the `SpringDate` anniversary trigger, one with the `FallDate` anniversary trigger. Both should fire 14 days before the date and repeat yearly.
- Send only to confirmed subscribers. Pending contacts must not enter the reminder automations.
- Use a fresh email address for each confirmation test. EmailOctopus rate-limits repeated confirmation sends to the same address.
- Leave sponsor or offer content out of reminder emails at launch. If you add it later, send only to the separate news and offers opt-in and label it clearly.
- `{{SenderInfo}}` must contain the TireSwap mailing address. Do not replace it with a custom address in individual templates.
- If the `date("F j")` filter does not render correctly in the editor, test with a seed contact and fall back to a text display field for the date.
