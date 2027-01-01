# Deploying the trading dashboard

`trading-dashboard/` is a private demo. It deploys to the Vercel project
`trading-dashboard`, which is connected to this repository.

- **Access:** Vercel Authentication covers every URL, production included, so
  only people signed in to the Vercel team can open it. Keep that setting on.
- **Settings:** root directory `trading-dashboard`, framework preset Vite.
- **When it deploys:** a push to `main` updates production and a push to another
  branch makes a preview. Commits that don't touch `trading-dashboard/` are
  skipped by the project's Ignored Build Step
  (`git diff --quiet HEAD^ HEAD -- .`).

The root `vercel.json` belongs to `landing/` and doesn't apply here, because
this project has its own root directory.

## Run it locally

```bash
cd trading-dashboard
npm ci
npm run dev
```

## Netlify

The GitHub Actions deploy to Netlify has been removed. The root `netlify.toml`
stays for now, because the Netlify project `transcendent-pithivier-0475ff` still
builds from this repository. Disconnect that project before deleting the file.
