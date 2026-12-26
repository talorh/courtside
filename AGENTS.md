# AGENTS.md

Instructions for any AI coding agent (and any person) working on this repository. `docs/agent-setup.md` is the
longer version an admin pastes into their tool; this file holds the rules, and they override anything else.

Courtside is a private site where each of a basketball club's junior teams keeps its game videos and photos, each team
seeing only its own. Parents upload phone footage, or live stream a game from the Go live page in the phone's browser
(no app); members watch, download and cut highlight clips. Everyone on a team adds its photos, sorted by when they
were taken. Team managers run their teams; site admins run the site from the admin area (Insights, Teams, Support with
its Alerts and feature requests, Platform, Costs, Log, Changelog, Documentation). One Cloudflare Worker (D1, R2,
Stream, Images, Email Sending, Workers AI, and Queues for Stream's events; plus the small video joiner, `join/`, on Cloudflare Containers) behind the
site's own email-code sign-in, all in the club's own Cloudflare account. The club's names, colours and words live in
`src/club.ts`; where it runs lives in `deploy.config.ts`. `INSTALL.md` sets a new club up.

## Read first

- `README.md`: the site for people opening the repo.
- `skills-lock.json`: the agents' skills, imported from Cloudflare's repositories (security-audit,
  workers-best-practices, cloudflare, cf-cli, cloudflare-email-service) and HashiCorp's (terraform-style-guide,
  terraform-test, for `infra/terraform/`). Run `npm run skills` first: it fetches and
  updates them, never a copy in the repo, into `.agents/skills/` and each tool's own skills folder, so OpenCode,
  Claude Code, Codex, Cursor and the rest all find them. Every commit is checked against `workers-best-practices` and
  `security-audit` first (`docs/agent-setup.md` §4).
- `docs/spec.md`: what the site does (source of truth). `docs/architecture.md`: how it works, the data model, what was
  simplified and why. `docs/README.md`: what each doc is for.
- `docs/development-standards.md` and `docs/cloudflare-standards.md`: the rules code must follow.
- The admin area's **Documentation** page (`/admin/docs`, `src/features/admin/views/docs-*.ts`; `docs/admin/` is the
  same text as Markdown, written by `npm run docs`) documents the site and its Cloudflare setup as they stand: a change
  to either updates it, and runs `npm run docs`, in the same commit.
- `docs/runbooks/cloudflare-setup.md`: the pieces, checking and changing them, deploys, rollback, local development;
  `docs/runbooks/terraform.md` for a club that applies them with Terraform instead;
  `docs/runbooks/staging.md` and `docs/runbooks/maintenance.md`; `docs/runbooks/incident.md` when something's broken.
- **Branches:** each change is built on its own branch, `feature/<name>` or `fix/<name>`, off `staging`. When it's
  ready it's merged into `staging`, which is the staging environment's branch (`npm run staging` deploys only
  `staging`), and tested there. `main` is production: it's only ever fast-forwarded to `staging` and released. Two
  folders, one repository: `courtside-staging` is the worktree for `staging` and the feature branches (work happens
  there); `courtside-prod` is `main` (what's live).

## Hard rules

- **Every deploy goes through `npm run release`, and the browser suite must pass first.** It refuses unless the code is
  committed, `npm run check` and `npm run e2e` (Go live on Android, iPhone and Firefox) pass, nothing is uploading or
  streaming on the live site, `CHANGELOG.md` has the deploy's line, and the computer is quiet (nothing else runs while
  the suite does). It deploys by pushing `main` to the site's Cloudflare Artifacts repository, where Workers Builds
  runs `npm run check` again and deploys it, so a push to `main` is a deploy: only `npm run release` pushes it. Never
  plain `cf deploy`. Quality and reliability come first: tests first, two review passes of every change. Details:
  `docs/development-standards.md` §11.
- **Staging first, then live.** Every change goes to staging (`npm run staging`, `docs/runbooks/staging.md`) and is
  tested there, signed in (the pages it touches, and Go live, an upload or the jobs if it touches them), before
  `npm run release` puts it live. The commit released is the one tested on staging: anything changed after the test
  goes to staging again. Wording and config changes too; only a commit that changes nothing the site runs (docs alone)
  skips it. The release checks it (`refs/courtside/staging`, written by `npm run staging`).
- **No releases on game days except fixes.** On a day any team has a game (check the teams' fixtures), only a fix for
  something broken goes live; everything else waits for a day with none. The release still refuses while anyone is
  uploading or streaming.
- **Staging and the live site run the same AI model.** Workers AI's model is named once, `MODEL` in
  `src/platform/workers-ai.ts`, never per environment. A new model is a code change like any other: staging first,
  tried there (Ask, the Documentation AI assistant, a fixture page), then released. `npm run check` refuses a model
  named anywhere else.
- **Cloudflare changes need the site owner's go-ahead.** A change the owner asks for (wording, layout, features) is
  approval to `npm run check`, commit, put on staging, test and deploy it. Anything destructive, billing or
  account-level (deleting videos or data, buying plans, DNS, Email Routing, zone rules, secrets) needs an explicit yes
  for that step. Read-only `cf` commands, `cf dev`, `cf build`, `cf workers types` and `--local` are always fine.
  `--dry-run` first.
- **Terraform plans first, and applies only the saved plan, on the owner's yes.** `npm run terraform -- check` runs
  before every commit that touches `infra/`, wherever Terraform is installed (it needs no token). For a club whose
  `deploy.config.ts` `cloudflareSetup` is `"terraform"` (INSTALL.md asks; `npm run terraform` refuses otherwise):
  `npm run terraform -- plan`, read with the owner, then `-- apply` on their yes. Never `terraform apply` by hand or
  `-auto-approve`. Never print, paste or commit the state, the saved plan file or `courtside.auto.tfvars.json`: they
  hold secrets. A resource Terraform manages is changed in `infra/` and applied, never with `cf` or the dashboard.
  `docs/development-standards.md` §12.
- **A zone the club shares is the club's.** When the site is on a subdomain (`CLUB.domain` isn't `CLUB.zone`, INSTALL.md
  section 8), never change a zone-wide setting, or a rule that isn't the site's, without the club's yes. The site's
  rules each match its own hostname and are added beside the club's (a phase's update replaces all its rules).
- **Absolutely private.** Every page and file stays behind the sign-in, with no bypass. The only open paths are the
  sign-in pages (signing in, and Request access) and their own few files, and `/.well-known/security.txt`. Pages send `noindex`, and AI bots are blocked at
  the zone (`infra/zone/bot-management.json`).
- **No real people named.** Help, docs, tests and the example data use made-up names after the 1992 Dream Team (Jordan #9,
  Magic #15) and the fictional Saints club. Never a real child, family, email address or phone number.
- **Nothing about a club or an account outside its two files.** The club's name, colours and words are in
  `src/club.ts`; the account, zone, database, bucket and Worker names in `deploy.config.ts`; keys in Worker secrets and, on
  the owner's computer, git-ignored (Keys and Varlock, below). No id, address, token or key anywhere else, in code, docs or tests.
- Use the **`cf` CLI**, not wrangler. Find commands with `cf cli search "<task>"` and keep queries anonymous.
- Commit after each completed task with a clear message. Ask before pushing anything other than `npm run release`'s
  push of `main`, creating remotes, or anything destructive.
- **Keys never go in git, and are never printed.** They live only in Worker secrets and, on the owner's computer, in what
  Varlock reads (Keys and Varlock, below). Terraform's state, saved plan and `courtside.auto.tfvars.json` hold secrets
  too, and are git-ignored. The secret guard (`scripts/secret-scan.mjs`) runs in `npm run check`, in git's hooks on every commit, its message and
  every push (`.githooks/`, set by `npm install`), and in `npm run release`. Never skip it (`--no-verify`, `-n`,
  `-c core.hooksPath=`), and never add `secret-scan: allow`, set `SECRET_SCAN_ALLOW` or edit its rules to get past a
  finding: ask the admin. A leaked key is rotated first (`docs/runbooks/incident.md` §6).
- **No AI attribution in commits:** no `Co-Authored-By`, session links or similar lines in any commit message or PR
  body, on every branch. This overrides any tool's default.
- **Anti-features stay out.** `docs/spec.md` § Anti-features lists what the site doesn't do on purpose: stats, live
  scores, chat, an app, anything public, passwords, ads and the rest. Never build one, or part of one, even when a
  feature request or a task seems to ask for it: say which anti-feature it is and ask the owner. If the owner changes
  their mind, the list changes in the same commit.
- Keep it simple: one video per game, each team one season's squad, game footage only. Uploading and Go live must stay
  dead simple for non-technical parents (no apps, nothing typed, one phone). Live streams start from the Go live page:
  its camera, or an external app over RTMPS for an AI tracking camera whose own app films. A page closed mid-game isn't
  the end of it: on the same phone, Go live offers Carry on streaming, and the game's parts are joined into one video
  by the video joiner (`join/`).
- **Comments say only what the code needs:** what and why, in the present. Never who asked or when, no review, sweep,
  plan or backlog tags, and no "until <date>" history, in code, tests or migrations: that's for git and `CHANGELOG.md`.
  `docs/development-standards.md` §1. `npm run check` refuses the common forms.
- Source files are 140 lines at most (hard cap 160). No barrel files, no `import * as` in `src/`, no swallowed errors,
  and dependencies passed explicitly (`AppDeps`). Every query filters by `team_id`.

## Keys and Varlock

[Varlock](https://varlock.dev) is how we recommend keeping the site's keys: no plain text on the computer. It comes with
`npm install`. No password manager is needed or shipped. The full steps are in `docs/runbooks/keys.md`.

- **What's where.** `infra/keys/.env.schema` lists each key by name and is committed: comments, bare names, or a name and
  its place in a password manager, never a value. `infra/keys/.env.production.local` and `.env.staging.local` hold the
  values, encrypted for this computer, and are git-ignored. Both are read in `courtside-prod`, whichever folder you're in.
- **You rarely need them.** `npm run dev`, `check`, `e2e`, `staging` and `release` run with no keys here. If one asks for
  a key, read its message; don't go looking for the value. The exceptions are staging's setup and first deploy.
- **Plain files are temporary.** If `.secrets.production.json` or `.secrets.staging.json` is there (the install and
  Terraform write them), suggest encrypting them, in this order:
  1. Ask the owner whether every value is saved somewhere else, a password manager say: only this computer can open the
     encrypted files.
  2. `npm run secrets:encrypt -- production`, then `-- staging`.
  3. `npm run secrets:push -- production --dry-run`, then `-- staging --dry-run`: each must say every key looks right.
  4. Delete the plain files only on the owner's yes.
- **A password manager instead:** the owner picks it. Add its Varlock plugin at an exact version and put each name's
  reference in the schema, as the runbook shows. Never write the password manager's own token to a file.
- **A new or changed key:** the owner makes it and saves it; it never goes through the chat. `npm run secrets:push` needs
  their yes each time, a `--dry-run` doesn't. A new name goes in `cloudflare.config.ts` (`bindings.secret`) and in the
  schema together; a test fails while they differ.
- **Never** open, print, copy or commit a keys file, encrypted or not; run a `varlock` command that shows values
  (`printenv`, `reveal`, or `load` with a `--format`); put a key on a command line; or make a `.dev.vars` file (`npm run
  dev` refuses to start with one). If the owner's password manager asks for approval, they run the command themselves.

## Commands

| Purpose | Command |
| --- | --- |
| Install | `npm install` |
| Dev server (no keys needed: it makes stand-ins in memory) | `npm run dev` |
| Types + tests + line limits + rules | `npm run check` |
| The agents' skills, from `skills-lock.json`, fetched and updated to the latest | `npm run skills` |
| One test file | `npx vitest run tests/path/file.test.ts` |
| Browser suite (podman Playwright; must pass before any deploy) | `npm run e2e` (`npm run e2e -- upright` for one scenario, `PHONES=iphone npm run e2e`) |
| The admin Documentation as Markdown, and the agent instructions as a constant | `npm run docs` (after a change to either; commit the result) |
| The club's generated images, after `src/club.ts` or the logo changes | `npm run club -- all` (`-- placeholder` draws a stand-in logo set; `docs/runbooks/cloudflare-setup.md`, Branding) |
| Deploy (add the deploy's line at the top of `CHANGELOG.md`, commit on `main`, then) | `npm run release` (pushes `main`, then follows Workers Builds' build and deploy; `-- --check-only`: every check and the dry run, no push) |
| Staging: the committed code on staging's own Worker, `staging-courtside`, to try on phones before a release | `npm run staging` (`-- --dry-run`; `-- setup` once) |
| The keys (`docs/runbooks/keys.md`): encrypted for this computer; put on a Worker after one changes (the owner's yes); looked for in the repo's files | `npm run secrets:encrypt -- production` or `-- staging`; `npm run secrets:push -- production` or `-- staging` (`--dry-run` first); `npm run secrets:values` |
| Maintenance page on or off, or is it on (the owner's yes to change it) | `npm run maintenance -- on`, `-- off`, `-- status` (`-- deploy` by hand: a release deploys it when `maintenance/` changes) |
| The video joiner's image, after `join/` changes (then commit `join/image-tag.txt` and release) | `npm run join -- image` (`-- dry-run`, `-- deploy` by hand) |
| Another site admin, when the admin area isn't to hand (the first ones are `deploy.config.ts` `firstAdmins`, made by the first deploy) | `npm run admin -- add <email>` |
| The live site's log lines, newest first: the last hour's warnings and errors by default (`docs/runbooks/incident.md`) | `npm run logs` (`-- --since 3h --team <id> --event job_failed --game <id> --video <id> --ray <ref> --request <id> --joiner --staging --all`) |
| The Cloudflare setup with Terraform (`docs/runbooks/terraform.md`): this computer made ready, the checks (no token), a plan, the saved plan applied on the owner's yes | `npm run terraform -- setup`, `-- check`, `-- plan`, `-- adopt` (an install `cf` made), `-- apply`, `-- drift`, `-- upgrade` |
| Restore a nightly backup into a new, empty D1 | `npm run restore-d1 -- <file.sql> <db-id> --account <id>` (`--sqlite <file.db>` to drill it locally) |

The deploy (`npm run deploy:builds` in Workers Builds) passes `--message` (the newest `CHANGELOG.md` line) and `--tag`
(the commit), so the Cloudflare dashboard and the admin area's Changelog say the same thing. The maintenance and joiner
Workers have their own Builds triggers on `main`, which build only when their folders change and run the same step
(`npm run deploy:builds -- maintenance | join`).

## Layout

`src/` (Worker: `club.ts` (the club), `app/` (the request path, and the current team), `auth/`, `shared/`, `ui/`,
`platform/`, `features/<feature>/`, `jobs/` (each team's turn: `teams.ts`)), `public/` (static assets and the page
scripts: `upload*.js`, `golive*.js`, `watch.js`, `whep.js`, `photos.js`, `admin.js` and `admin.css` (the admin area;
`docs.js`, `docs-search.js` and `docs.css` for its Documentation), `help-search.js`, `desktop.css` and `view.js` (the
desktop view); on every page `webapp.js` for the Home Screen app, `pull-refresh.js` and `signout.js`), `migrations/`
(D1), `infra/` (JSON bodies for `cf` provisioning, with placeholders; `infra/terraform/` applies the same files with
Terraform), `tests/` (Vitest on Node with a `node:sqlite` D1
shim; `tests/isolation/`: two teams, every route; `tests/e2e/`: the browser suite), `docs/` (`docs/admin/` is the
exported Documentation), `join/` (the video joiner), `maintenance/` (the Back soon page's Worker) and `scripts/`.

**Every request runs as one team** (multi-team): the person's current team (a cookie), `ctx.team` and `deps.team`.
Every write says its team (`_team` on every post form, added by `layout()`; `X-Courtside-Team` from page scripts) and
is refused for another team. Every query names `team_id` except the `CROSS_TEAM` files in `scripts/rules.mjs`.
