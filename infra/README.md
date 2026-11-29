# Hosting Crosswalk

Crosswalk is live at <https://crosswalk.nilaygautam.com>.

## What runs where

- One container on Azure Container Apps, `ca-crosswalk` in `rg-crosswalk`, serves the API and the built web app.
  It runs in Stepwise's container environment, `cae-stepwise`, so the two projects share one environment.
- It never runs more than one copy, because live sessions are held in its memory.
  It scales to zero when nobody is using it, and an open session keeps it awake.
- Accounts are kept in the `crosswalk` database on Stepwise's Postgres server, `psql-stepwise-q1umj6`, under its own `crosswalk` login, which owns that database and nothing else.
  The server lets in the container's outbound addresses only, besides Stepwise's own rules.
- Images are kept in Crosswalk's registry, `crcrosswalk8ttsl5`.
- `crosswalk.nilaygautam.com` is a DNS-only CNAME in Cloudflare, with an `asuid` TXT record, and Azure issues its certificate.
  It is not proxied, so Azure can see its own address when it renews the certificate.
- Terraform state is in the `stnilaytfstatee35e51` storage account in `rg-nilaygautam-tfstate`, under the key `crosswalk.tfstate`.

## Deploying

A push to `main` runs the Deploy workflow (`.github/workflows/deploy.yml`).
It builds the image on GitHub, pushes it to the registry, and rolls the container app onto it.
It signs in to Azure as the `id-crosswalk-github-deploy` managed identity with OpenID Connect, trusted only for this repository's `production` environment, so no Azure secret is stored in GitHub.
Azure for Students does not allow building images inside Azure, which is why the build happens on GitHub.
The database is migrated when the server starts.

The `production` environment holds these variables, none of them secret: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `ACR_NAME`, `APP_HOSTNAME`.

## Secrets

The container app holds three secrets, set through Terraform variables and never committed:

- `database-url`: the `crosswalk` login's connection string.
- `auth-secret`: signs sign-in sessions.
- `ai-key-secret`: seals users' AI keys.
  Losing it makes every stored key unreadable, so it must be carried over to any new server.

The server refuses to start with `DATABASE_URL` set but either secret missing, since a secret it made up would be lost on restart.

## Changing the infrastructure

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
terraform apply
```

Terraform leaves the running image and the custom domain alone: the Deploy workflow moves the image forward, and the domain was bound once with the Azure CLI:

```sh
az containerapp hostname add -g rg-crosswalk -n ca-crosswalk --hostname crosswalk.nilaygautam.com
az containerapp hostname bind -g rg-crosswalk -n ca-crosswalk --hostname crosswalk.nilaygautam.com \
  --environment cae-stepwise --validation-method CNAME
```

## Recovering a password

There is no password reset by email yet, so a forgotten password is reset with the API's script, run inside the container.
The container already holds the database address and secrets, and only it is let through the database's firewall:

```sh
az containerapp exec -g rg-crosswalk -n ca-crosswalk \
  --command "node --import tsx scripts/reset-password.ts ada@example.com"
```

The script asks for the new password twice and never shows it.

## Email

Azure Communication Services sends the confirmation and password reset emails from `crosswalk@mail.nilaygautam.com` (`infra/terraform/email.tf`).
The sending domain is a subdomain, so its SPF, DKIM, and DMARC records in Cloudflare leave the root domain's mail alone.
The container app gets the connection string as the `email-connection` secret, and the server refuses to start without it.
After the first apply adds the DNS records, the domain is verified once:

```sh
az communication email domain initiate-verification -g rg-crosswalk --email-service-name ecs-crosswalk \
  --domain-name mail.nilaygautam.com --verification-type Domain
az communication email domain initiate-verification -g rg-crosswalk --email-service-name ecs-crosswalk \
  --domain-name mail.nilaygautam.com --verification-type SPF
az communication email domain initiate-verification -g rg-crosswalk --email-service-name ecs-crosswalk \
  --domain-name mail.nilaygautam.com --verification-type DKIM
az communication email domain initiate-verification -g rg-crosswalk --email-service-name ecs-crosswalk \
  --domain-name mail.nilaygautam.com --verification-type DKIM2
```

## Not done yet

- Google sign-in, which needs a Google OAuth client for this domain.
