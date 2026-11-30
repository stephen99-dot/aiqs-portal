# How-to videos

Short screen recordings of the portal doing each thing, shown under **How-to
videos** in the menu, on the dashboard card, and from the "Watch how" buttons.
The catalogue (titles, blurbs, which page and package each belongs to) is in
`server/learn.js`; the server serves this folder at `/videos`, so the files are
not part of the app bundle the iPhone app downloads.

One `<key>.mp4` (H.264, 1280×800, captioned on screen and narrated) and one
`<key>.jpg` poster per video. To replace a video with your own recording, drop
in an mp4 with the same name — nothing else needs to change. To add one, add a
row to `VIDEOS` in `server/learn.js` and the two files here.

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
