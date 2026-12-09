# Connect your email

Builders send their quotes, contracts, invoices, variations and payment
reminders from their **own** mailbox.

**The rule: a builder's client email never goes out from the AI QS address.**
It goes through the builder's connected mailbox, or it is not emailed at all.

| | Not connected | Connected |
|---|---|---|
| Client email | **Not sent.** The builder gets the link to share themselves (WhatsApp, text, their own email) | Sent from `Gormley Property Solutions <stephen@gormley.co.uk>` |
| Replies | — | Straight back to the connected mailbox |
| Sent folder | — | The builder's own |
| Payment reminders and chasers | Not sent | Sent from the builder's mailbox |

Three ways to connect:

* **Gmail / Google Workspace** and **Outlook / Microsoft 365**: one-click
  sign-in (OAuth), once the portal's Google / Microsoft apps are set up (below).
* **Any other mailbox** (iCloud, Yahoo, AOL, BT, Virgin Media, Zoho, Fastmail,
  their own domain at IONOS / GoDaddy / Hostinger / cPanel hosting, or Gmail
  with an app password): the builder types the address and password. Works
  with no setup on our side. See "Other email (SMTP)" below.

The builder connects on **Branding → Sending email** (`/branding`), or right
where they send: the estimate send dialog and the contract editor show
"From … · Change", which opens the same card in place. They can send
themselves a test, and from then on every builder-branded email uses their
mailbox.

Code: `server/emailConnection.js` (OAuth, SMTP, token storage, sending),
`server/emailConnectionRoutes.js` (`/api/email-connection/*`),
`server/mailer.js` (picks the route), `src/components/EmailSenderCard.js`.

## What goes through the builder's mailbox

Everything `mailer.sendMail()` sends **without** `platform: true`:
quote and estimate sends (including MAX's), invoice sends, invoice chasers,
automatic payment reminders, variation sends and the accountant export.

Platform mail (`platform: true`), meaning mail from AI QS **to the builder**
or the admin (acceptances, questions, credit alerts, "your contract was
signed", admin notices), uses the platform SMTP account. It is never addressed
to a builder's client.

## When the builder isn't connected, or their mailbox fails

Nothing is sent to the client. `sendMail()` returns
`{ ok: false, delivery: 'manual', reason }` with `reason`:

* `NOT_CONNECTED`: no working mailbox (never connected, disconnected, or the
  connection was just found dead).
* `SEND_FAILED`: the mailbox refused this one email (rate limit, outage).
* `NO_RECIPIENT`: no address to send to.

Send routes return `emailed_to: null` and `email_problem: <reason>`. The
estimate and contract pages say "Not emailed" and give the link to share.
`mailer.canSend(userId)` is true only with an active connection; the invoice
chaser and accountant export refuse with `EMAIL_NOT_CONNECTED` without one,
and automatic payment reminders wait (the stage stays unsent until they
connect).

If the failure means the connection is dead (access revoked, password changed,
permission removed), it is marked `needs_reconnect`, the builder gets **one**
email (from AI QS, to them) saying the email was not sent and asking them to
reconnect, and the Branding page shows a Reconnect button. Rate limits and
outages are passing failures: that one email is not sent and the connection
stays on. So is a refusal of the platform's own app credentials (an expired
client secret): see "When the app's own credentials are refused".

Contracts: when the client's signed copy (or cancellation confirmation) can't
be emailed, the builder's own "contract signed" / "cancelled" email says so and
carries the signed copy for them to pass on; the signing page tells the client
to download their copy instead of promising an email.

`mail_log` records every attempt: `sent_via` is `google`, `microsoft`, `smtp`
or `platform`; `status` is `sent`, `failed` or `manual` (not sent), with the
reason in `error`.

## Security

* **Send-only scopes.** Gmail `gmail.send`, Microsoft Graph `Mail.Send`. The
  portal cannot read anyone's inbox.
* **Tokens are encrypted at rest** with AES-256-GCM. The key is `EMAIL_TOKEN_KEY`,
  or is derived from `JWT_SECRET` when that is unset. Changing the key means
  builders need to reconnect. Nothing else breaks.
* **The connect must finish in the browser that started it.** `/connect` sets
  the PKCE verifier as an httpOnly cookie on the builder's signed-in browser,
  and the callback refuses to finish without it. A builder therefore cannot
  send someone else a connect link to attach *that person's* mailbox to their
  own account.
* **Disconnect** deletes the tokens and revokes the grant at Google. Microsoft
  has no per-app revoke API; the builder can remove "AI QS" at
  account.microsoft.com → Privacy → Apps and services.

## Other email (SMTP)

`POST /api/email-connection/smtp {email, password, host?, port?, username?}`.

* **The server is found from the address.** Known providers by domain
  (gmail.com, icloud.com, yahoo.co.uk, btinternet.com, virginmedia.com…), then
  by the domain's MX records (Google Workspace, IONOS, GoDaddy, Hostinger,
  Zoho, Fastmail). Anything else is tried at `mail.<domain>` on 465, and the
  builder can type the server, port and username under "Change server
  settings". `GET /api/email-connection/smtp/detect?email=` gives the form its
  hints before they type a password.
* **App passwords.** Gmail, iCloud, Yahoo, AOL and Fastmail refuse the normal
  password; the form says so and links to the page that makes one.
* **Microsoft is refused** (outlook.com, hotmail, live, and any domain whose MX
  is Microsoft 365): Microsoft has switched off password sign-in for sending
  (SMTP AUTH basic auth). The form points them to Connect Outlook instead.
* **The login is checked before it is saved** (`transporter.verify()`), and a
  wrong password, an unreachable server or a server without TLS is explained
  in plain words. Nothing is stored until it works.
* **Stored like the tokens:** `email_connections.provider = 'smtp'`, the
  server and login sealed with AES-256-GCM in `refresh_token`. The password is
  never sent back to the browser.
* **Only public servers, only over TLS.** The server name is looked up once,
  private, loopback, link-local and CGNAT addresses are refused, and the
  connection goes to the address that was checked (TLS still checks the
  certificate against the name). Port 465 is TLS from the start; 587, 2525 and
  25 must upgrade with STARTTLS before the password is sent. Connect attempts
  are rate-limited (8 per 10 minutes).
* **When the password changes**, the email is not sent and the builder is
  asked once to reconnect, as for Gmail / Outlook.
* **Sent folder:** Gmail files SMTP mail in Sent; most other providers don't,
  so the card only promises a Sent copy for Gmail.
* It works inside the iOS / Android app too (no browser sign-in involved).

## Setting up Gmail / Google Workspace

The existing Google sign-in client (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`)
is reused with one more scope. To use a separate Google Cloud client for mail,
set `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` instead.

1. **Google Cloud console**: open the project that holds the sign-in client.
2. **APIs & Services → Library**: enable the **Gmail API**.
3. **Google Auth Platform → Clients**: open the web client and add the
   authorised redirect URI
   `https://aiqs-portal.onrender.com/api/email-connection/callback/google`
   (in general `<PORTAL_BASE_URL>/api/email-connection/callback/google`).
4. **Google Auth Platform → Data access**: add the scope
   `https://www.googleapis.com/auth/gmail.send`. Google lists it as *sensitive*.
5. **Google Auth Platform → Audience**:
   * **Testing**: only the test users you list (up to 100) can connect, and
     Google expires their access **after 7 days**, so the connection breaks
     weekly. Fine for trying it out with a few builders.
   * **In production**: submit the app for **verification** (Branding page →
     verification). Google wants a homepage and privacy policy on a domain you
     have verified in Search Console, a short demo video of the connect and
     send, and a sentence on why you need `gmail.send`. Until it is verified,
     builders see a "Google hasn't verified this app" warning and at most 100
     can connect. `gmail.send` is sensitive, not restricted, so no paid
     security assessment is needed.
   * Verification checks that the domains you send people to are ones you own.
     If `onrender.com` causes trouble there, put the portal on your own domain
     (e.g. `portal.theaiqs.com`), update `PORTAL_BASE_URL` and the redirect URI.

## Setting up Outlook / Microsoft 365

One app registration covers every builder: personal Outlook.com / Hotmail /
Live accounts and Microsoft 365 work accounts.

1. **entra.microsoft.com → Applications → App registrations → New
   registration**.
   * Name: **The AI QS** (builders see this on Microsoft's consent screen).
   * Supported account types: **Accounts in any organizational directory and
     personal Microsoft accounts**. Any other choice locks out either
     Hotmail/Outlook.com or Microsoft 365 users.
   * Redirect URI: platform **Web** (not SPA, not Public client),
     `https://aiqs-portal.onrender.com/api/email-connection/callback/microsoft`.
     It must match `PORTAL_BASE_URL` + `/api/email-connection/callback/microsoft`
     exactly.
2. **Overview**: copy the *Application (client) ID* into `MICROSOFT_CLIENT_ID`
   on Render. (The *Directory (tenant) ID* is not needed: the portal signs in
   through `/common`.)
3. **Certificates & secrets → Client secrets → New client secret**, 24 months.
   Copy the **Value** column straight away (it is shown once) into
   `MICROSOFT_CLIENT_SECRET`. The *Secret ID* next to it looks similar and is
   the most common mistake: Microsoft refuses it with `AADSTS7000215`.
4. **API permissions → Add a permission → Microsoft Graph → Delegated**:
   `Mail.Send`, `User.Read`, `offline_access`, `openid`, `email`. None need
   admin consent. Do not add `Mail.Read` or anything wider: the portal only
   sends.
5. **Branding & properties**: logo, home page `https://theaiqs.co.uk`, terms
   `https://theaiqs.co.uk/terms.html`, privacy
   `https://theaiqs.co.uk/privacy.html`.
6. Redeploy on Render, then **Branding → Sending email → Connect Outlook** with
   your own account and **Send a test email**.

### Work accounts and "Need admin approval"

Personal Outlook.com / Hotmail accounts can connect as soon as the above is
done. Many Microsoft 365 companies only let staff approve apps from a
*verified publisher*; until The AI QS is one, those builders are sent back with
`?email=admin_approval` and told to ask their IT admin, who approves it once
for the whole company (Entra → Enterprise applications → The AI QS → Grant
admin consent).

To remove that step for everyone, complete **publisher verification**:

1. Join the **Microsoft AI Cloud Partner Program** (free) in Partner Center
   with an address on the business domain, and get the account verified. Note
   the **Partner ID** (formerly MPN ID).
2. Prove the domain. It must be the domain of the contact email used in
   Partner Center (ours: `theaiqs.com`, the Google Workspace domain), and the
   domain document uploaded there must be for the same one.
   * **DNS (used here):** Entra → **Domain names → Add custom domain**, add
     the TXT record it shows at the domain's DNS host (TXT only: leave the MX
     records alone, mail stays with Google), **Verify**. Then in the app
     registration, **Branding & properties → Publisher domain → Update →
     Select a verified domain**.
   * **Or a file on the website:** serve
     `https://<domain>/.well-known/microsoft-identity-association.json`
     containing

     ```json
     { "associatedApplications": [ { "applicationId": "<MICROSOFT_CLIENT_ID>" } ] }
     ```

     then **Publisher domain → Update → Verify a new domain**.
3. **Branding & properties → Publisher verification → Add Partner ID**.

The consent screen then shows a blue verified badge and most companies' default
settings let staff connect without IT.

### When the app's own credentials are refused

Secrets expire. When Microsoft (or Google) refuses the **app** rather than a
builder (`invalid_client`, `unauthorized_client`, or `AADSTS7000215`,
`7000222`, `700016`, `7000218`, `700027`, `50012`):

* no builder's connection is touched and nobody is asked to reconnect;
* the email is not sent (`reason: SEND_FAILED`) and the builder is told it is
  a problem on our side and to share the link themselves for now;
* the admin (`ADMIN_EMAIL`) gets one email, at most every six hours per
  provider, with what Microsoft said and how to fix it;
* a connect attempt comes back with `?email=unavailable`.

Put a new secret's Value into `MICROSOFT_CLIENT_SECRET`, redeploy, and every
existing connection works again.

### Sign-in results on the Branding page

The callback returns to `/branding?email=<result>&provider=microsoft`:

| Result | Meaning |
|---|---|
| `connected` | Saved; the mailbox is shown |
| `denied` | The builder pressed Cancel |
| `admin_approval` | Their company needs IT to approve the app (`AADSTS90094`, `90095`, `90099`, `65001`) |
| `unavailable` | Our app registration or secret was refused; the admin has been emailed |
| `scope_missing` | They unticked "send email" |
| `badstate` | Expired or replayed sign-in, or a different browser |
| `failed` | Anything else; the reason is in the server log |

Microsoft limits one email (with attachments, as MIME) to about 4 MB.

## Environment variables

| Variable | Needed for | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Gmail | Already set for Google sign-in |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` | Gmail (optional) | A separate Google client just for mail |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Outlook | From the Entra app registration; the secret's *Value*, not its ID |
| `ADMIN_EMAIL` | Alerts | Where "sending is down" alerts go |
| `EMAIL_TOKEN_KEY` | Both (recommended) | 32+ random characters. Falls back to `JWT_SECRET` |
| `PORTAL_BASE_URL` | Both | Already set; the redirect URIs are built from it |

A provider's button only appears once its two variables are set. "Other email
(SMTP)" needs nothing beyond the encryption key, so it is always offered.

## The iOS and Android app

Google refuses sign-in inside an app's web view, and the connect must finish in
the browser that started it. So in the app the card shows **Connect on the
website**, which opens the portal in the in-app browser, and re-checks the
status when that browser closes. Once connected, the app's emails use the
mailbox like everything else: the connection lives on the server.

## Local development

Set `PORTAL_BASE_URL=http://localhost:3000` (the CRA dev server proxies `/api`
to the Express server) and add
`http://localhost:3000/api/email-connection/callback/google` (and/or
`…/microsoft`) as a redirect URI on the provider. The cookie is not marked
`Secure` outside production, so plain `http://localhost` works.

Tests: `node --test server/emailConnection.test.js`. Google, Microsoft and SMTP
are all scripted, so no accounts are needed.
