# Hostinger uploads for theaiqs.co.uk

The marketing site (homepage-default.php and the static pages it links) is
hosted on Hostinger, not served by this repo's Express app. The files in
this folder belong in the site root on Hostinger, alongside the homepage.

To deploy: Hostinger hPanel → Files → File Manager → `public_html/` →
upload `robots.txt` and `sitemap.xml`. Then confirm both load in a browser:

- https://theaiqs.co.uk/robots.txt
- https://theaiqs.co.uk/sitemap.xml

Then submit `sitemap.xml` in Google Search Console (Indexing → Sitemaps).

The sitemap lists the pages linked from the homepage: `/`,
`send-drawings.html`, `officeinabox.html`, `privacy.html`, `terms.html`.
If a listed page doesn't exist on the live site, delete its line before
uploading; when new pages are added to the site, add a line here too.
(`officeinabox.html` is linked from one version of the homepage — check it
loads before keeping it.)

## Referrals, the Affiliates tab and the shorter menu

Three more files, uploaded the same way (File Manager, replace when asked):

| File here | Goes to on Hostinger | What it does |
|---|---|---|
| `send-drawings.html` | `public_html/send-drawings.html` | Adds a **Referral code** box to the form. Opened from someone's link (`?ref=CODE`) it fills itself in and says who sent them; a builder can also type a code they were given. The code goes in with the enquiry, so the referrer is credited. |
| `assets/theme.js` | `public_html/assets/theme.js` | The existing light/dark switch, plus an **Affiliates** link (with an "Earn 20%" badge) in the top menu and phone menu of every page, and **Blog** and **Affiliate programme** links in the footer's Service column. Change `AFF_PCT` at the top of the affiliates part if the commission changes. |
| `assets/theme.css` | `public_html/assets/theme.css` | The existing theme styles, plus a shorter desktop menu: How It Works, Deliverables, Blog, AI Trades Pilot and FAQ are hidden from the top bar on desktop. They stay in the footer and in the phone menu. |

`assets/theme.js` and `assets/theme.css` go in the `assets` folder, not the
site root. After uploading, open the site in a private window (or clear the
cache in hPanel) to see the change: browsers keep the old files for a while.
