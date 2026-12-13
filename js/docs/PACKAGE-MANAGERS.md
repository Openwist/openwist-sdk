# Installing, running and publishing with npm, pnpm, yarn and bun

`@openwist/sdk` has no dependencies and ships plain ES modules, so every manager installs it the same way. Checked on 12 Dec 2026 with npm 10.9, pnpm 10.28, Yarn 1.22 (classic) and Bun 1.4: each one installed the packed tarball, imported both entry points, and ran the `openwist` command (`--version`, `ask`, `datasets`) against a live test server.

## Use it

| | Add to a project | Run the CLI without installing |
|---|---|---|
| npm | `npm install @openwist/sdk` | `npx @openwist/sdk ask "hello"` |
| pnpm | `pnpm add @openwist/sdk` | `pnpm dlx @openwist/sdk ask "hello"` |
| Yarn | `yarn add @openwist/sdk` | `yarn dlx @openwist/sdk ask "hello"` (Yarn 2 and later; Yarn 1 uses `npx`) |
| Bun | `bun add @openwist/sdk` | `bunx @openwist/sdk ask "hello"` |

Install the `openwist` command globally with `npm i -g @openwist/sdk`, `pnpm add -g @openwist/sdk`, `yarn global add @openwist/sdk` or `bun add -g @openwist/sdk`.

Inside a project the command is `npx openwist`, `pnpm exec openwist`, `yarn openwist` or `bunx openwist`.

```js
import { Openwist } from "@openwist/sdk";        // browser-safe
import { Openwist } from "@openwist/sdk/node";   // adds files, workflows
```

TypeScript needs `"moduleResolution": "node16"`, `"nodenext"` or `"bundler"` so the `exports` map is read. Types are included.

Scripts and CI: a command that is given a question never waits for piped input. To include piped text, add `-` (`git diff | openwist ask "review" -`).

## Publish (maintainers)

The package name is scoped, so it must be published as public. `package.json` already sets `"publishConfig": { "access": "public" }`.

1. Run the tests: `npm test` (or `bun test test/core.test.js`, and the same for the other three files).
2. Check the tarball: `npm pack --dry-run`. It should list `src/`, `bin/`, `index.d.ts`, `node.d.ts`, `README.md`, `LICENSE`, `CHANGELOG.md` and this file, and nothing else.
3. Sign in to npm with an account that owns the `@openwist` scope and has two-factor authentication on: `npm login`.
4. Publish: `npm publish`. Use the same command with pnpm (`pnpm publish --no-git-checks` if the working tree is not a git checkout) or Yarn (`yarn publish`); Bun's equivalent is `bun publish`. Whichever you use, the result is the same tarball.
5. Verify from a clean folder: `npm view @openwist/sdk version`, then `npx @openwist/sdk@0.2.0 --version`.

For releases from GitHub Actions, publish with provenance so npm shows where the package was built: give the job `permissions: { contents: read, id-token: write }`, set up Node 20 or later with `registry-url: https://registry.npmjs.org`, and run `npm publish --provenance`. Store the npm token as a repository secret, never in a file.

Publishing is final for a version number: a published version cannot be replaced, only deprecated. Bump `version` in `package.json` and `src/client.js` (`VERSION`) together; the tests check that `openwist --version` matches.
