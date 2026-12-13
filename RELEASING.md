# Releasing the Openwist SDK

Releases are published by GitHub Actions using **trusted publishing**: GitHub proves to PyPI and npm
that a specific workflow in this repository is running, and they accept the upload with no password,
no token and no one-time code stored anywhere. Every release also waits for a human approval in
GitHub, and PyPI and npm both attach a signed record of where the package was built.

Nobody needs a publishing token any more, and once the steps below are done there is nothing left
to steal that would let someone publish.

## One-time setup

Do these in order. Steps 1 and 2 are on GitHub; 3 and 4 are on the package sites; 5 is the last step
because it turns the old way of publishing off.

### 1. GitHub: organisation and repository

Organisation `Openwist`:
- **Settings → Authentication security → Require two-factor authentication** for everyone in the organisation.
- Keep two owners if you can, and keep the recovery codes of every account offline. One lost phone should not lock the company out of its own packages.

Repository `Openwist/openwist-sdk`:

| Where | Setting |
| --- | --- |
| Settings → Environments → New environment `pypi` | **Required reviewers**: the people who may approve a release. **Deployment branches and tags**: selected, add the tag pattern `python-v*`. |
| Settings → Environments → New environment `npm` | Same, with the tag pattern `js-v*`. |
| Settings → Rules → Rulesets → New branch ruleset for `main` | Require a pull request, require the CI checks to pass, block force pushes and deletion. |
| Settings → Rules → Rulesets → New tag ruleset for `python-v*` and `js-v*` | Restrict creation, update and deletion to repository admins. A tag is what starts a release, so who can create one is who can start one. |
| Settings → Actions → General | Workflow permissions: **Read repository contents**. Fork pull requests: **Require approval for all outside collaborators**. Allowed actions: GitHub's own plus `pypa/*` and `oven-sh/*`. |
| Settings → Advanced Security | Turn on Dependabot alerts and security updates, secret scanning with push protection, and private vulnerability reporting. Leave code scanning to the `CodeQL` workflow in this repository (do not also turn on the default setup). |

The environment names must be exactly `pypi` and `npm`: the package sites check them.

### 2. Pin the actions to commit hashes (recommended)

The workflows name actions by version tag, such as `actions/checkout@v4`. A tag can be moved; a commit hash cannot.
On a machine that is signed in to GitHub, run [`pinact`](https://github.com/suzuki-shunsuke/pinact) once
(`pinact run`) and commit the result. Dependabot, already configured, then keeps the hashes current.
If your Actions settings offer "Require actions to be pinned to a full-length commit SHA", turn it on afterwards.

### 3. PyPI: add the trusted publisher

Sign in to pypi.org (with your two-factor method), open the **openwist** project, **Manage → Publishing**,
and add a GitHub publisher with exactly these values:

| Field | Value |
| --- | --- |
| Owner | `Openwist` |
| Repository name | `openwist-sdk` |
| Workflow name | `publish-pypi.yml` |
| Environment name | `pypi` |

### 4. npm: add the trusted publisher

Sign in to npmjs.com, open the package `@openwist/sdk`, **Settings → Trusted Publisher**, choose GitHub Actions and enter:

| Field | Value |
| --- | --- |
| Organization or user | `Openwist` |
| Repository | `openwist-sdk` |
| Workflow filename | `publish-npm.yml` |
| Environment name | `npm` |

The package's `repository.url` already points at `github.com/Openwist/openwist-sdk`; npm checks that it matches.

### 5. Turn the old way off (after the first release works)

Do this only after a release has gone out through the workflow, so you are never locked out.

- **npm:** package **Settings → Publishing access → Require two-factor authentication and disallow tokens**. Then **Access Tokens**: delete every token (classic and granular).
- **PyPI:** **Account settings → API tokens**: delete every token. (PyPI has no "disallow tokens" switch; with no tokens left, the only way to publish is the workflow.)
- Confirm two-factor is on for each account, and that the recovery codes are stored offline.

## Making a release

1. Change the version in the source. Python: `python/src/openwist/version.py`. JavaScript: `js/package.json`, and add a `## X.Y.Z` section to `js/CHANGELOG.md`.
2. Open a pull request, wait for CI, merge it into `main`.
3. Tag the merge commit and push the tag. The tag name decides what is published:

   ```bash
   git checkout main && git pull
   git tag -s python-v0.2.0 -m "Python 0.2.0"   # or: js-v0.2.0 for npm
   git push origin python-v0.2.0
   ```

   (`-s` signs the tag; use `-a` if you have no signing key set up.)
4. Open the run under **Actions**. The first job checks that the tag is on `main` and matches the version in the source, runs the tests and builds the package. The second job stops at **Review pending deployments**: approve it.
5. Check the package page. PyPI shows the attestation; npm shows the provenance badge with a link back to the workflow run.

Python and JavaScript are released separately and can have different version numbers.

## If something fails

| Symptom | Cause |
| --- | --- |
| `Tag says X but the source says Y` | The tag and the version in the source differ. Fix the source, merge, delete the tag and tag again. |
| `merge-base` step fails | The tagged commit is not on `main`. Merge first, tag after. |
| PyPI: `invalid-publisher` | One of the four values in step 3 does not match: workflow file name, environment name, repository name or owner. |
| npm: `ENEEDAUTH`, `E404` or "not authorized" on publish | The trusted publisher in step 4 does not match the workflow file name or environment, or the package was created under a different name. |
| npm: complaint about the npm version | Trusted publishing needs npm 11.5.1 or newer; the workflow installs it. Check that step ran. |
| The publish job never starts | It is waiting for an approval in the environment, or the tag does not match the environment's tag pattern. |
| A version was published by mistake | Neither site lets a version be replaced. Publish a new version. On PyPI, yank the bad one; on npm, deprecate it (`npm deprecate`). |

## Not covered here

The `/v1` gateway endpoints in `gateway/` are deployed with the Exa backend, not with this workflow. See `gateway/API-SPEC.md`.
