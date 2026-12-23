#!/usr/bin/env bash

set -Eeuo pipefail

readonly STATE_FILE="/var/lib/settlecheck-cd/deployed-sha"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

[[ "${EUID}" -eq 0 ]] || fail "Run this script as root"
[[ "${GITHUB_REPOSITORY:-}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || \
  fail "GITHUB_REPOSITORY must use OWNER/REPOSITORY format"

for command in curl node tar; do
  command -v "${command}" >/dev/null 2>&1 || fail "Required command not found: ${command}"
done

github_api() {
  curl \
    --fail \
    --location \
    --silent \
    --show-error \
    --header "Accept: application/vnd.github+json" \
    --header "X-GitHub-Api-Version: 2022-11-28" \
    --header "User-Agent: SettleCheck-CD" \
    "$1"
}

main_response="$(github_api "https://api.github.com/repos/${GITHUB_REPOSITORY}/commits/main")"
main_sha="$(
  printf '%s' "${main_response}" | node -e '
    const fs = require("node:fs");
    const response = JSON.parse(fs.readFileSync(0, "utf8"));
    if (typeof response.sha !== "string" || !/^[0-9a-f]{40}$/.test(response.sha)) {
      throw new Error("GitHub returned an invalid main commit SHA");
    }
    process.stdout.write(response.sha);
  '
)"

deployed_sha=""
if [[ -f "${STATE_FILE}" ]]; then
  deployed_sha="$(<"${STATE_FILE}")"
fi

if [[ "${main_sha}" == "${deployed_sha}" ]]; then
  echo "Already deployed: ${main_sha}"
  exit 0
fi

runs_url="https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&head_sha=${main_sha}&per_page=1"
runs_response="$(github_api "${runs_url}")"
ci_sha="$(
  printf '%s' "${runs_response}" | node -e '
    const fs = require("node:fs");
    const response = JSON.parse(fs.readFileSync(0, "utf8"));
    const run = Array.isArray(response.workflow_runs) ? response.workflow_runs[0] : undefined;
    if (run === undefined) process.exit(0);
    if (
      run.event !== "push"
      || run.head_branch !== "main"
      || run.status !== "completed"
      || run.conclusion !== "success"
      || typeof run.head_sha !== "string"
      || !/^[0-9a-f]{40}$/.test(run.head_sha)
    ) {
      throw new Error("GitHub returned an invalid successful CI run");
    }
    process.stdout.write(run.head_sha);
  '
)"

if [[ -z "${ci_sha}" ]]; then
  echo "Current main commit has no successful CI run yet: ${main_sha}"
  exit 0
fi
[[ "${ci_sha}" == "${main_sha}" ]] || fail "CI run SHA does not match current main"

source_dir="$(mktemp -d /tmp/settlecheck-cd.XXXXXX)"
cleanup() {
  rm -rf -- "${source_dir}"
}
trap cleanup EXIT

curl \
  --fail \
  --location \
  --silent \
  --show-error \
  "https://github.com/${GITHUB_REPOSITORY}/archive/${main_sha}.tar.gz" \
  | tar --extract --gzip --strip-components=1 --directory "${source_dir}"

echo "Deploying successful main commit: ${main_sha}"
(
  cd "${source_dir}"
  bash scripts/deploy-ec2.sh
)

state_temp="${STATE_FILE}.tmp"
printf '%s\n' "${main_sha}" > "${state_temp}"
chmod 0640 "${state_temp}"
mv -f -- "${state_temp}" "${STATE_FILE}"
echo "Recorded deployed commit: ${main_sha}"
