# Hosting Crosswalk

Crosswalk is live at <https://crosswalk.nilaygautam.com>.

The code in this repository runs on Cloudflare Workers.
The site itself is still on Azure until the move below is carried out, once, by hand.
Until then, do not merge this code to `main`: see "Moving the site from Azure".

## What runs where

- One Worker, `crosswalk`, serves everything from one origin.
  `apps/api/wrangler.jsonc` describes it.
- The built web app (`apps/web/out`) is the Worker's static assets.
  A page is served from the edge without running any code.
- Everything under `/api` runs the Worker, which is the Hono app in `apps/api/src`.
- Accounts, sign-in sessions, linked computers, and sealed AI keys are in the D1 database `crosswalk`.
- Each live session is one Durable Object, `SessionObject`, named by the session's id.
  The running command and each open tab hold a WebSocket to it, and it relays between them.
  It holds the session in memory only and never writes to its storage.
- Each account has one more Durable Object, `DirectoryObject`, which knows which of the account's sessions are live, for the page that lists them and for unlinking a computer.
  It holds that in memory only too.
- A Worker starts in milliseconds, so nothing has to be kept awake and nobody waits for the site.
- A session's Durable Object stays in memory for as long as a command or a tab is connected to it, and that time is what the site uses of the Workers plan.

## Deploying

A push to `main` runs the Deploy workflow (`.github/workflows/deploy.yml`), once the repository variable `CLOUDFLARE_DEPLOY` is `true`.
It builds the web app, applies the D1 migrations in `apps/api/drizzle/`, and then runs `wrangler deploy`.
The database is migrated by the deploy, before the new code goes live, and never when the server starts.

The workflow needs these, in the repository's settings:

- The repository variable `CLOUDFLARE_DEPLOY`, set to `true`.
- In the `production` environment, the secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token that may edit Workers scripts and D1 in the account.
- In the `production` environment, the variables `CLOUDFLARE_ACCOUNT_ID` and `APP_HOSTNAME` (`crosswalk.nilaygautam.com`).

The No waiting workflow (`.github/workflows/no-waiting.yml`) asks the site for its first page and its first API answer twice a day, and fails if either takes a second or more.

## Settings and secrets

The Worker's settings that are not secret are in `wrangler.jsonc`: that it is the hosted site, its address, and the address its email comes from.

Its secrets are Worker secrets, set once with `wrangler secret put <NAME>` from `apps/api`, and never committed:

- `CROSSWALK_AUTH_SECRET`: signs sign-in sessions.
- `CROSSWALK_AI_KEY_SECRET`: seals users' AI keys.
  Losing it makes every stored key unreadable, so it is carried over from Azure unchanged.
- `CROSSWALK_RESEND_API_KEY`: sends email.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: Google sign-in, when there is an OAuth client for this domain.

The Worker answers every request with an error, and names the missing setting in its log, when a secret is missing or the hosted site has no email key.

## Running it on a laptop

`pnpm start` builds the web app and serves it with the API at <http://localhost:8787>, in the local Workers runtime that `wrangler` brings.
The D1 database and the Durable Objects are on the laptop, in `apps/api/.data/state`.
`apps/api/scripts/serve.mjs` is what starts it: it makes the two secrets in `apps/api/.data` on the first start, applies the migrations to the local database, and then runs `wrangler dev`.
Nothing is sent to Cloudflare and no Cloudflare account is needed.

## Moving the site from Azure

This is done once.
The old command cannot talk to the new site and the new command cannot talk to the old site, so do every step in one sitting, and merge to `main` only at step 7.
Merging publishes the new command, and from then on an older installed command is told, in one sentence, to update.

1. Sign in and make the database, from `apps/api`:

   ```sh
   pnpm exec wrangler login
   pnpm exec wrangler d1 create crosswalk
   ```

   Put the `database_id` it prints into `apps/api/wrangler.jsonc`.
   Done: `wrangler.jsonc` holds the id of the `crosswalk` database.

2. Set the secrets, with the values the Azure container has (`az containerapp secret show -g rg-crosswalk -n ca-crosswalk --secret-name <name>`).
   `wrangler secret put` offers to create the Worker when it does not exist yet.

   ```sh
   pnpm exec wrangler secret put CROSSWALK_AUTH_SECRET     # Azure's auth-secret
   pnpm exec wrangler secret put CROSSWALK_AI_KEY_SECRET   # Azure's ai-key-secret, unchanged
   pnpm exec wrangler secret put CROSSWALK_RESEND_API_KEY  # Azure's resend-api-key
   ```

3. Make the tables:

   ```sh
   pnpm exec wrangler d1 migrations apply crosswalk --remote
   ```

4. Copy the accounts, linked computers, and sealed keys across.
   The Postgres server lets in the container's addresses only, so add a firewall rule for this computer first, and remove it after.

   ```sh
   DATABASE_URL='<the crosswalk login's connection string>' pnpm copy-accounts accounts.sql   # in apps/api
   pnpm exec wrangler d1 execute crosswalk --remote --file accounts.sql
   rm accounts.sql
   ```

   The file holds password hashes, sign-in tokens, and sealed keys, so it is deleted once it is loaded.
   An account made on the site after this step is not copied, so go straight on.

5. Free the site's name for the Worker.
   Terraform owns the two DNS records that point it at Azure:

   ```sh
   cd infra/terraform   # set up as "Changing what is left on Azure" says
   terraform destroy -target=cloudflare_dns_record.app -target=cloudflare_dns_record.verify
   ```

   The Resend records under the same subdomain are not Terraform's and stay.

6. Give GitHub what the Deploy workflow needs, as "Deploying" lists, and set `CLOUDFLARE_DEPLOY` to `true`.

7. Merge to `main`.
   The Deploy workflow puts the site on the Worker at `crosswalk.nilaygautam.com`, and CI publishes the new command.

8. Check it, as an account that existed before the move: log in on the site, open the AI keys page and see the keys that were there, run `crosswalk` on a linked computer without linking it again, and start a run with an AI step.
   Run the No waiting workflow by hand once and see it pass.

9. Remove what is left on Azure, once the site has been right for a few days:

   ```sh
   cd infra/terraform
   terraform destroy
   ```

   That removes the container app, the registry, the two identities, and the firewall rule.
   Stepwise keeps its own container environment and Postgres server.
   Then drop the `crosswalk` database and its `crosswalk` login on that Postgres server, delete `infra/terraform/` from this repository, and delete the `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, and `ACR_NAME` variables from the `production` environment.

## Changing what is left on Azure

Until step 9, the Azure container is described by `infra/terraform/`.
It keeps one copy awake (`min_replicas = 1`), paid from the Azure credit, so nobody waits for it to start; that takes effect with the next `terraform apply`.

```sh
cd infra/terraform
terraform init \
  -backend-config="resource_group_name=rg-nilaygautam-tfstate" \
  -backend-config="storage_account_name=stnilaytfstatee35e51" \
  -backend-config="container_name=tfstate" \
  -backend-config="key=crosswalk.tfstate"
export TF_VAR_azure_subscription_id=$(az account show --query id -o tsv)
export TF_VAR_cloudflare_api_token=$(security find-generic-password -s cloudflare-api-token -w)
export TF_VAR_cloudflare_zone_id=<the nilaygautam.com zone id>
export TF_VAR_database_url=... TF_VAR_auth_secret=... TF_VAR_ai_key_secret=...
export TF_VAR_resend_api_key=$(security find-generic-password -s resend-api-key -w)
terraform apply
```

The container runs the last image that was built before this code, since `main` no longer builds one.

## Recovering a password

A person who can open their email uses "Forgot your password?" on the log in page.
For one who cannot, set a new password from a computer where `wrangler` is signed in to the Cloudflare account:

```sh
pnpm reset-password ada@example.com --remote
```

The script asks for the new password twice and never shows it, and signs out every browser and linked computer of that account.
Without `--remote` it changes the database of the server on this laptop.

## Email

[Resend](https://resend.com) sends the confirmation and password reset emails, from `noreply@crosswalk.nilaygautam.com`.
The domain `crosswalk.nilaygautam.com` is added and verified in the Resend dashboard, which also adds its DNS records in Cloudflare.
They sit under the subdomain (`send.crosswalk` and `resend._domainkey.crosswalk`), beside the site's own record, and leave the root domain's mail alone.
The Worker has the API key as the secret `CROSSWALK_RESEND_API_KEY`, which only needs permission to send.

## Not done yet

- Google sign-in, which needs a Google OAuth client for this domain.
