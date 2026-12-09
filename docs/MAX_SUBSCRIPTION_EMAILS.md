# MAX subscription emails

Code: `server/maxNotices.js`, called from `stripe-webhook.js`, `billingRoutes.js`
(cancel / resume on the plan page) and `appleIap.js` (App Store notifications).

## To the admin (`ADMIN_EMAIL`)

| When | Subject |
|---|---|
| Someone subscribes on the website (with or without an account yet) | New MAX subscriber: … |
| Someone subscribes in the iPhone app | MAX started in the iPhone app — … (appleIap.js) |
| They cancel (renewal off; MAX stays on to the end of the period) | MAX cancelled: … |
| They turn it back on before it ends | MAX back on: … |
| MAX comes off without a cancellation first (unpaid, refund, cancelled in Stripe) | MAX ended: … |
| A payment fails / later goes through | MAX payment failed: … / MAX payment recovered: … |

Each says the plan, the account email and how many paying subscribers there are now.

## To the customer when a payment fails

1. At once: "Your AI QS MAX payment didn't go through", with **Update my card**
   (the plan page, where Manage billing opens Stripe's billing portal) and the
   invoice's own **pay now** page.
2. After 3 days: a reminder.
3. After 7 days: a last reminder (MAX will be switched off if it can't be taken).

They stop as soon as the payment goes through (the customer gets a short
"went through, thanks") or the plan ends (the customer is told MAX is off,
their work is saved, and how to restart). MAX stays on meanwhile: Stripe keeps a
`past_due` subscription live while it retries.

App Store subscriptions: Apple bills and retries, so the reminders say where to
update the payment method on the iPhone instead of linking to Stripe. Sandbox
purchases never email the customer.

A sweep runs a minute after boot and then twice a day; state is in
`max_payment_issues`.

## Stripe setup

The webhook endpoint (`/api/stripe/webhook`) must receive **`invoice.payment_failed`**
as well as `checkout.session.completed`, `customer.subscription.updated`,
`customer.subscription.deleted` and `invoice.paid`
(Stripe → Developers → Webhooks → the endpoint → Add events).

How long Stripe keeps retrying, and whether it then cancels the subscription,
is set in Stripe → Settings → Billing → Revenue recovery. "Cancel the
subscription" after the last retry is what switches MAX off for an unpaid card.
If Stripe's own failed-payment emails to customers are on there too, customers
get both; turn Stripe's off to leave these.
