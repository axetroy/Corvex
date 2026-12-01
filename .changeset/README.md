# Changesets

This repository uses [Changesets](https://github.com/changesets/changesets) to version and publish `@axetroy/corvex` to npm.

## Adding a changeset

When a change affects published behavior, add a changeset before merging:

```sh
pnpm changeset
```

Pick the bump type (patch / minor / major) and write a short summary. The changeset file lands in `.changeset/`.

## How releases work

- Merging a PR that contains changesets does **not** publish immediately.
- The `Release` workflow watches `main`. When changesets are present it opens (or updates) a "Version Packages" PR that applies the version bumps and writes `CHANGELOG.md`.
- Merging that "Version Packages" PR triggers `changeset publish`, which publishes to npm and creates the git tag.
- The same workflow keeps the existing container publish (GHCR) and GitHub release behavior for `v*` tags.

## Publishing (npm trusted publishing / OIDC)

No `NPM_TOKEN` is used. Publishing authenticates via npm trusted publishing (OIDC):

- The `Release` workflow has `id-token: write`; npm ≥ 11.5.1 is installed in CI.
- On npmjs.com, add a trusted publisher for `@axetroy/corvex`: organization/user `axetroy`, repository `Corvex`, workflow filename `release.yml` (no extension). Optionally restrict to `npm publish` only and disallow tokens.
- `changesets/action` publishes with `pnpm run release` (`changeset publish`) using the OIDC identity; provenance is emitted automatically.

Keep the workflow filename `release.yml` — changing it breaks the trusted-publisher binding.

## Manual publish (maintainers)

```sh
pnpm run build
pnpm run release
```