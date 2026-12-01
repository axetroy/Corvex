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

## Required secret

- `NPM_TOKEN` — an npm automation token with publish access to the `@axetroy` scope. Add it in the repository's Actions secrets. Publishing uses npm trusted publishing / token auth via `changesets/action`.

## Manual publish (maintainers)

```sh
pnpm run build
pnpm run release
```