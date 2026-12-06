# Releasing `pixelsplat`

## Pre-publish checklist (one-time for `0.1.0`)

1. **Rename & make repository public**
   - Rename `alexngai/gaussian-splats` → `alexngai/pixelsplat` and set visibility to **Public** (required for npm `--provenance` and Trusted Publishing).
   - Merge PR #1 into `main`.
2. **Verify package locally**
   ```sh
   git checkout main && git pull
   npm ci
   npm run check
   npm pack --dry-run
   ```
   Confirm the tarball contains only `dist/**`, `package.json`, `README.md`, and `LICENSE` (~105 KB packed).
3. **Publish `0.1.0` once locally to claim the package name on npm**
   ```sh
   npm login
   npm publish --access public
   ```
4. **Configure npm Trusted Publishing (zero stored `NPM_TOKEN`)**
   - Open `https://www.npmjs.com/package/pixelsplat/access` → **Trusted Publisher** → **GitHub Actions**:
     - **Organization or user:** `alexngai`
     - **Repository:** `pixelsplat`
     - **Workflow filename:** `release.yml`

## Publishing subsequent versions (`0.1.1+`)

```sh
npm version patch   # or minor / major (updates package.json + creates vX.Y.Z tag)
git push origin main --follow-tags
```

Pushing the `vX.Y.Z` tag triggers [`.github/workflows/release.yml`](.github/workflows/release.yml), which verifies the tag matches `package.json`, runs `npm run check`, publishes to npm with `--provenance` via OIDC, and creates a GitHub Release.
