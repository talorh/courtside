# 24. Setting up a computer

*Courtside Documentation › Changing it. [Contents](README.md).*

Reading the site's figures needs nothing but an admin's sign-in. Changing the site needs a computer (Linux or a Mac: the scripts use bash and podman) with the code, the tools and a Cloudflare login. These steps are done by hand, once, in this order; Working with an AI coding agent picks up from the end of them. A club setting the site up for the first time follows the repository's `INSTALL.md` instead, which ends here.

### 1. A seat in the Cloudflare account

The account's owner adds your email as a member of the club's Cloudflare account. Your Cloudflare login is then the key to everything else: the dashboard, the `cf` command line, and the deploys.

### 2. The tools

| Tool | Why | How |
| --- | --- | --- |
| Node 26 (.node-version has the exact release the site is tested with) | The Worker's tools, tests and scripts run on it. Its npm runs a package's install script only when package.json's allowScripts names it (workerd's, for cf) | The system's own package: nodejs26 on Fedora (with nodejs26-bin and nodejs26-npm-bin, to make it the node and npm), node@26 from Homebrew on a Mac. Where the system's Node is older, the official build from nodejs.org, checked against its published checksum and unpacked into ~/.local. Never a script piped into a shell |
| git | The code, its branches and the second folder | The system's own package |
| podman | The browser test suite runs Playwright in a container, and the release won't run without it | On Fedora, sudo dnf install podman; on a Mac, brew install podman, then podman machine init and podman machine start |
| The `cf` command line | Cloudflare's own CLI: staging deploys, the release's tokens, reading the account | `npm install -g cf` (with sudo where npm's global folder needs it). The project's own copy in node_modules is what the scripts run |
| Terraform and cf-terraforming (only for a club that uses Terraform) | The Cloudflare setup as Terraform, with `npm run terraform` (Cloudflare setup, With Terraform) | `npm run terraform -- setup` installs cf-terraforming from Cloudflare's releases, checked against their published checksums, and shows the commands for Terraform 1.10 or later from HashiCorp's own packages on this system |

### 3. Log in to Cloudflare

Logging in opens the browser to sign in to Cloudflare and approve the command line; then check it answers with your email and the club's account. A computer that works with several Cloudflare accounts makes a named profile instead and tells the scripts about it with `CF_PROFILE`. The login stays in its own file, not the system's keyring, because the release and staging scripts read its token from there: put the export line in your shell profile (~/.bashrc, or ~/.zshrc on a Mac) as well, so no cf command moves it later.

```
export CLOUDFLARE_AUTH_USE_KEYRING=false
cf auth login
cf auth whoami
# Or, with several accounts on this computer:
cf auth create club && export CF_PROFILE=club
```

### 4. Get the code

Clone the club's own repository (its copy of Courtside, wherever it keeps it) into a folder named for the Worker with `-prod` on the end. The release pushes `main` to a second place, the Cloudflare Artifacts repository in the account (Where the code lives), with a token it makes for the moment: there's nothing to set up for that.

```
mkdir -p ~/git && cd ~/git
git clone <the club's repository> courtside-prod
```

### 5. The second folder: a git worktree

`courtside-prod` stays on `main`, what's live. The work happens in a second folder, `courtside-staging`, a worktree of the same repository: it shares every commit and branch, but has its own files on its own branch.

```
cd ~/git/courtside-prod
git branch staging main
git worktree add ../courtside-staging staging
git worktree list
```

### 6. The keys (the owner only)

Releases, staging deploys and local development need no keys: each Worker has its own. The owner keeps the originals, to set staging up and to change one, in `courtside-prod` alone. We recommend Varlock, which the install brings: it encrypts them for this computer alone, or reads them from a password manager, so none is on the computer in plain text. The install writes `.secrets.production.json` and `.secrets.staging.json` first. Save the values in a password manager, then:

```
cd ~/git/courtside-prod
npm install
npm run secrets:encrypt -- production
npm run secrets:encrypt -- staging
npm run secrets:push -- production --dry-run   # reads them back; sends nothing
npm run secrets:push -- staging --dry-run
rm .secrets.production.json .secrets.staging.json
```

`docs/runbooks/keys.md` has the rest: a password manager in place of the encrypted files, and changing a key.

### 7. Install, and run the site locally

In each folder, `npm install`. In `courtside-staging`, the local database's migrations, then the dev server, where you're signed in as the address `deploy.config.ts` names for development. Its keys are stand-ins, made as it starts and never in a file, so real Stream and R2 don't work locally; staging is where those are tried.

```
cd ~/git/courtside-staging
npm install
npm run dev:db && npm run dev:seed
npm run dev
```

Then `npm run check` in that folder: types, every unit test, the line limits and the rules. It passes on a fresh checkout, and it's the first thing an agent runs.
