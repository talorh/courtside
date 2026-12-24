# Runbook: the site's keys

Each Worker has its own copy of its keys, as Worker secrets, and the owner keeps the originals. Everyday work needs none
of them: a release and a staging deploy only check that the names are on the Worker, and `npm run dev` makes stand-ins
in memory. The originals are read when staging is first set up and when a key changes.

**We recommend [Varlock](https://varlock.dev)**, which `npm install` brings, so no key sits on a computer in plain text.
No account, password manager or paid service is needed.

| Way | Where the keys are | What it needs |
| --- | --- | --- |
| **Encrypted on this computer** (recommended to start with) | `infra/keys/.env.production.local` and `.env.staging.local`, git-ignored, each value encrypted by Varlock | Nothing more |
| **In a password manager** (recommended once several people look after the site) | Your password manager; Varlock asks it each time | That manager's Varlock plugin |
| **Plain files** | `.secrets.production.json` and `.secrets.staging.json`, git-ignored | Nothing. The install writes these first; encrypt them, then delete them |

`infra/keys/.env.schema` lists each key by name and is committed. It holds no values: the secret guard refuses any line
in it that isn't a comment, a name, or a name and its place in a password manager.

| Site | Its own keys | Shared |
| --- | --- | --- |
| `production` | `STREAM_KEY_ID`, `STREAM_KEY_JWK`, `STREAM_API_TOKEN`, `CF_INSIGHTS_TOKEN`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `TURNSTILE_SECRET` | |
| `staging` | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `TURNSTILE_SECRET` | The other four are production's |

## The commands

```bash
npm run secrets:encrypt -- production          # .secrets.production.json into infra/keys/.env.production.local, and read back
npm run secrets:encrypt -- staging             # the same for staging
npm run secrets:push -- staging --dry-run      # reads staging's keys and checks each looks right; sends nothing
npm run secrets:push -- staging                # puts them on staging's Worker
npm run secrets:push -- production --dry-run   # the same for the live site; sends nothing
npm run secrets:push -- production             # puts them on the live Worker, at once (the owner's yes)
npm run secrets:values                         # whether any key's real value is in a file of the repo
```

They print names, never values. Varlock's usage reporting is turned off in every call.

The files are always read and written in the repository's own folder, `courtside-prod`, whichever folder you run these in,
so there's one copy and nothing to link. If a plain file is there too with a different value, the commands stop and say
so, rather than send the older one.

**A new club:** the live Worker isn't there until something makes it. `npm run secrets:push -- production` does, holding
only its keys and answering "Not set up yet", and the first `npm run release` puts the site on it. Staging's first
`npm run staging` makes staging's.

## Encrypting the keys on this computer

1. Save every value somewhere safe that isn't this computer, a password manager's vault say: only this computer can open
   the encrypted files, so they're no backup.
2. `npm run secrets:encrypt -- production`, then `-- staging`. Each value is encrypted, read back and compared before
   the command says it's done.
3. `npm run secrets:push -- production --dry-run`, and the same for `staging`.
4. Delete `.secrets.production.json` and `.secrets.staging.json` in `courtside-prod`, and any links to them in
   `courtside-staging`.

The command says what holds the key that opens them: the computer's own security chip or keychain where it has one, or a
file in your home folder. With a file, anything running as you could open them, an AI agent's shell included. That still
keeps them out of backups of the repo, searches, screenshots and chats, but a password manager that asks each time is
stronger.

## Using a password manager

Varlock has plugins for several: 1Password, Bitwarden, Proton Pass, KeePass and others
([the list](https://varlock.dev/plugins/overview/)). Courtside ships with none, so pick your own. It's a change like
any other (a branch, staging, a release), as the commands read the schema in `courtside-prod`. The plugin's page gives
the exact lines; for 1Password they'd be:

1. `npm install -D @varlock/1password-plugin`, at an exact version.
2. In `infra/keys/.env.schema`, above the `# ---`, the plugin's own comment lines:

   ```
   # @plugin(@varlock/1password-plugin)
   # @initOp(allowAppAuth=true)
   ```

3. Below it, each name's place, with `${KEYS_FOR}` standing for `production` or `staging`:

   ```
   TURNSTILE_SECRET=op("op://Club site/${KEYS_FOR}/TURNSTILE_SECRET")
   ```

4. The four keys staging shares name production's place outright, as `staging` has no copy of them:
   `STREAM_API_TOKEN=op("op://Club site/production/STREAM_API_TOKEN")`.
5. Move any encrypted files (`infra/keys/.env.*.local`) out of the folder: Varlock would read them first, so the
   commands refuse while both are there.
6. `npm run secrets:push -- production --dry-run`, the same for `staging`, then delete the files.

Don't put the password manager's own token in a file here: it would open the vault with nobody asked. Use its app, so a
person approves each time.

## Changing a key

1. Make the new key (`docs/runbooks/incident.md` §6 says how for each) and save it in your password manager.
2. Put it where the scripts read it. Encrypted here: a `.secrets.production.json` (or `.secrets.staging.json`) with only
   the changed names in it, then `npm run secrets:encrypt -- <site>`, which keeps the others, then delete the file.
3. `npm run secrets:push -- production`, `-- staging`, or both: staging shares the Stream keys and the Insights token.
4. Check the site: sign in, play a video, upload a photo and a short video, open Platform.
5. Delete the old key where it was made, then `npm run secrets:values`.

Unless a key has leaked, pick a day with no games and nothing uploading: links already given out stop working when the
R2 or Stream signing key they were made with goes.

## For AI coding agents

- Never open, print or copy a keys file, encrypted or not, and never run `varlock printenv`, `reveal` or `load` in a
  format that shows values.
- `secrets:encrypt` and a `--dry-run` are yours to run. `secrets:push` changes a Worker's secrets, so it needs the
  owner's yes for that step. Deleting the plain files does too: ask whether the values are saved elsewhere first.
- If the owner uses a password manager, let them run these in their own terminal: they approve what they started.
