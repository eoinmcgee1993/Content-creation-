# Phiraya (phone-agent)

Marketing pages for Phiraya, an AI phone agent that answers clinic calls in Thai
and English, books appointments, and follows up on LINE.

This folder is a standalone project with no build step and no tests: plain
HTML/CSS/JS, one file per page.

| Path | What it is |
|---|---|
| `landing.html` | One-page site: hero with call demo, how it works, features, LINE follow-up, contact. |
| `phiraya-video-preview.html` | Preview page: phone mockup playing the call demo, a recorded "Hear Phiraya" greeting, LINE chat mockup. |
| `assets/portraits/phiraya-portrait.jpg` | Phiraya's portrait, cropped from her reference headshot. Caller avatar on both pages. |
| `assets/video/phiraya-call-demo-v2.mp4` | 10 s, 768×768 H.264, silent call demo. Autoplays muted on `landing.html`; if it can't play, they fall back to a transcript / animated call screen. |
| `assets/portraits/phiraya-vertical-first-frame.jpg` | 720×1280 crop of her half-length reference image; the start frame for the vertical demo. |
| `assets/video/phiraya-call-demo-vertical.mp4` | 10 s, 768×1344 H.264, silent. Made with MiniMax H3 Max (via ElevenLabs) from the first frame above. Fills the phone screen on `phiraya-video-preview.html`. |
| `assets/audio/phiraya-call.mp3` | 10.5 s, the three Thai transcript lines on `landing.html`. ElevenLabs v3: Phiraya is "Bua" (`wNftMm9mfNi0FgrxUWTC`, the same voice as her Anam live call), the caller is "Orn" (`wwyecXqn9Jcny1iriCQT`). Plays from the "Play sound" button; not lip-synced to the video. |
| `assets/audio/phiraya-greeting.mp3` | 5 s, the greeting on `phiraya-video-preview.html`, voiced by Bua. |

## Run locally
```bash
python3 -m http.server 8000 --directory phone-agent
# open http://localhost:8000/landing.html
```

## Before going public
- Set `CONTACT_URL` in both `landing.html` and `phiraya-video-preview.html` (same value) to a WhatsApp link: `https://wa.me/<country code and number, digits only>?text=Hi%2C%20I%27d%20like%20to%20book%20a%20demo%20of%20Phiraya.` The demo buttons stay hidden while it is empty. The number becomes public on the site and in this repo.
- ~~Have a native speaker check the Thai copy.~~ Done: the owner reports the native-speaker review in `THAI_REVIEW.md` came back with no changes.
- Have a Thai speaker listen to the two clips in `assets/audio/`. The wording was reviewed; the AI pronunciation has not been.

## Deploying
Live at **https://phiraya.vercel.app** (Vercel project `phiraya`, Root
Directory `phone-agent`, linked to this repo). Every merge to `main` that
touches the repo redeploys it to production; `vercel.json` serves the landing
page at `/` and drops the `.html` from page URLs. Vercel's login wall applies
to preview deployments only, so the production address is public.

Older copies: an AppDeploy upload at https://phiraya-k26cvg.v2.appdeploy.ai
(does not update from `main`), and a Netlify Drop upload at
`phiraya.netlify.app`, which answers 404/429 while that Netlify team is
restricted.

The root `netlify.toml` publishes `trading-dashboard/`, so don't connect a
Netlify site that builds from this repo for these pages.
