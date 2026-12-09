# How-to videos

Short screen recordings of the portal doing each thing, shown under **How-to
videos** in the menu, on the dashboard card, and from the "Watch how" buttons.
The catalogue (titles, blurbs, which page and package each belongs to) is in
`server/learn.js`; the server serves this folder at `/videos`, so the files are
not part of the app bundle the iPhone app downloads.

One `<key>.mp4` (H.264, 1280×800, captioned on screen and narrated) and one
`<key>.jpg` poster per video. To replace a video with your own recording, drop
in an mp4 with the same name — nothing else needs to change. To add one, add a
row to `VIDEOS` in `server/learn.js` (with its `stage`) and the two files here.

## The flow

The videos run in the order a builder works, grouped into stages
(`STAGES` in `server/learn.js`); the How-to page numbers them in that order
and the player moves on to the next one when a video ends.

| Stage | Videos |
|---|---|
| 1. Set up once | `around` the portal · `rates` · `branding` · `email` (send from your own address) |
| 2. See the job | `job` · `room` · `visualiser` · `report` |
| 3. Price it | `max` · `materials` (live merchant prices) · `estimate` |
| 4. Win it | `contract` (from the estimate) · `sign` (the client signs on their phone) |
| 5. Bigger jobs | `submit` (drawings to the QS team) |

`email`, `contract` and `sign` are recorded in that order on one demo
account, so the story carries through: the mailbox is connected, the contract
goes out from it, and the signed copy is emailed to both sides. Client email
only ever goes from the builder's own mailbox — the videos never show the
portal sending for them.

How they are made (the same recipe as the AI Trades Pilot how-to videos, in
`scripts/howto-videos` of that repo):

- The real portal, driven step by step by a script against a seeded demo
  account, with the caption bar and the pointer drawn over the page. A line is
  spoken while the pointer moves; the next line waits for it to finish, so the
  narration sets the pace.
- Narration is OpenAI text-to-speech (`gpt-4o-mini-tts`, the "fable" voice)
  reading the captions word for word, directed as a friendly British colleague
  showing a builder round.
- The soundtrack is "The Happy Customer" by The Fly Guy Five (the AI Trades
  Pilot track, `scripts/howto-videos/assets/soundtrack.mp3` there), sitting
  low under the voice and dipping while the narrator speaks.
- The finished video plays at 1.2×: picture and narration together, pitch
  kept; the music keeps its own tempo. Loudness is set once for the whole mix
  (−16 LUFS) with a limiter on the peaks.
