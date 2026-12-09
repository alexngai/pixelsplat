# Releasing `pixelsplat`

## Pre-publish checklist (one-time for `0.1.0`)

1. **Verify repository visibility & merge PR #1**
   - Ensure `alexngai/pixelsplat` visibility is **Public** (required for npm `--provenance` and Trusted Publishing).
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

Bump the version on `main`; landing the bump is the release. Either directly:

```sh
npm version patch   # or minor / major (updates package.json + package-lock.json, commits "X.Y.Z")
git push origin main
```

or in a pull request (`npm version patch --no-git-tag-version`, commit, merge).

Every push to `main` runs [`.github/workflows/release.yml`](.github/workflows/release.yml). When `package.json`'s version isn't on npm yet, it runs `npm run check`, publishes to npm with `--provenance` via OIDC, and creates the `vX.Y.Z` tag and its GitHub Release at that commit. Other pushes publish nothing. No tag push is needed (a local tag from `npm version` is harmless; pushing it changes nothing). To retry a failed publish, re-run the workflow, or run it by hand from the Actions tab (`workflow_dispatch`).
