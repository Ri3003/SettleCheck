# AWS EC2 deployment

This runbook targets Ubuntu 26.04, Node.js 22, MySQL 8.4 on localhost, and a
single `systemd`-managed SettleCheck process. It does not provision AWS
resources. Use AWS Systems Manager Session Manager or another approved delivery
mechanism to place a clean repository checkout on the instance; no permanent
AWS access key is needed by the application.

## Required configuration

Create `/etc/settlecheck/settlecheck.env`, owned by `root:root` with mode `0600`:

```text
NODE_ENV=production
PORT=3000
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=settlecheck_runtime
DB_PASSWORD=replace-with-runtime-password
DB_NAME=settlecheck
DATABASE_POOL_MAX=5
DB_ALLOW_PUBLIC_KEY_RETRIEVAL=false
```

Every name above is required for production deployment. The pool is deliberately
limited to five connections for a `t3.micro`. Keep the file outside the checkout
and never commit it. Values must use syntax accepted by both a systemd
`EnvironmentFile` and Bash; simple unquoted values are recommended.

The runtime account should have only the DML permissions required by the
application. Do not put its password on a command line or in the repository.

The production setting `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=false` is mandatory. Use a
local MySQL account/authentication configuration that works without public-key
retrieval; do not weaken this setting to make authentication pass.

## Deploy

Prerequisites are Node.js 22 at `/usr/bin/node` (the tested EC2 version is
22.22.1), Corepack, and `curl`. MySQL must be running, and the target database
and least-privilege runtime database user must already exist. Creating that
database principal is an operator-controlled action and is intentionally not
automated.

## Apply migrations manually

Before the first deployment, use a separate schema-owner account to apply every
file in `migrations/` once, in numeric filename order. Apply later migration
files during an appropriate maintenance window before deploying application
code that depends on them. The SQL files are intentionally not idempotent: stop
and inspect the schema if MySQL reports an error, and never rerun an already
successful file. See `migrations/README.md` for the procedure and verification
queries. Keep schema-owner credentials out of the repository and deployment
environment.

The MySQL client prompts for the schema-owner password, keeping it out of shell
history and process arguments:

```bash
mysql --host=127.0.0.1 --user=settlecheck_schema_owner --password settlecheck < migrations/001_initial_schema.sql
mysql --host=127.0.0.1 --user=settlecheck_schema_owner --password settlecheck < migrations/002_add_request_fingerprint.sql
```

For future schema changes, run only the newly added migration files, in numeric
order, before deploying the corresponding application version.

From a clean checkout, run:

```bash
sudo install -d -o root -g root -m 0700 /etc/settlecheck
sudo install -o root -g root -m 0600 /path/to/prepared/settlecheck.env /etc/settlecheck/settlecheck.env
sudo bash scripts/deploy-ec2.sh
```

The script is safe to run again. It creates the non-login `settlecheck` system
user if needed, copies an allowlisted set of source files into a new release
under `/opt/settlecheck/releases`, installs the exact lockfile dependencies,
builds TypeScript, prunes development dependencies, and switches
`/opt/settlecheck/current` to the new release. Install and build run in an empty
environment and cannot inherit database passwords. The script installs and
restarts the systemd unit, then requires a successful `GET /health` from
localhost. If restart or health validation fails, it restores and restarts the
previous release when one exists. Database migrations are never run by this
script.

## Operations

Useful SSM Session Manager commands are:

```bash
sudo systemctl status settlecheck --no-pager
sudo journalctl -u settlecheck -n 100 --no-pager
curl --fail http://127.0.0.1:3000/health
```

The health route proves that the HTTP process is serving requests; by design it
does not query MySQL. The application binds only to `127.0.0.1`; expose it only
through a separately approved ingress design. The service runs with a 384 MiB
V8 heap ceiling to leave memory for MySQL and the operating system on the 1 GiB
instance.

## GitHub Actions deployment

`.github/workflows/cd.yml` runs only after the `CI` workflow succeeds on `main`.
It assumes a short-lived AWS role with GitHub OIDC, downloads that successful
commit from the public GitHub repository on the instance, and invokes
`scripts/deploy-ec2.sh` through SSM Run Command. The instance needs outbound
HTTPS access to GitHub, an active SSM managed-node connection, and the existing
root-owned `/etc/settlecheck/settlecheck.env`. Database passwords remain only on
the instance.

Create these GitHub repository **Variables**, not secrets:

- `AWS_ROLE_ARN`: ARN of the OIDC deployment role.
- `EC2_INSTANCE_ID`: existing Sydney EC2 instance ID.

Configure the AWS IAM OIDC provider with issuer
`https://token.actions.githubusercontent.com` and audience `sts.amazonaws.com`.
The deployment role trust policy must restrict assumption to this repository's
`main` branch:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:<OWNER>/<REPOSITORY>:ref:refs/heads/main"
      }
    }
  }]
}
```

Attach only the permissions needed to run `AWS-RunShellScript` on the existing
instance and inspect its result:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": [
        "arn:aws:ssm:ap-southeast-2::document/AWS-RunShellScript",
        "arn:aws:ec2:ap-southeast-2:<ACCOUNT_ID>:instance/<INSTANCE_ID>"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "ssm:GetCommandInvocation",
      "Resource": "*"
    }
  ]
}
```

The existing EC2 instance profile must already allow the SSM agent to operate;
the CD role needs no SSH, EC2 mutation, database, S3, or long-lived access-key
permissions.
