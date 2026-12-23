#!/usr/bin/env bash

set -Eeuo pipefail

readonly APP_USER="settlecheck"
readonly APP_GROUP="settlecheck"
readonly APP_ROOT="/opt/settlecheck"
readonly COREPACK_CACHE="${APP_ROOT}/.cache/node/corepack"
readonly RELEASES_DIR="${APP_ROOT}/releases"
readonly CURRENT_LINK="${APP_ROOT}/current"
readonly CONFIG_DIR="/etc/settlecheck"
readonly RUNTIME_ENV_FILE="${CONFIG_DIR}/settlecheck.env"
readonly SERVICE_FILE="/etc/systemd/system/settlecheck.service"
readonly SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly RELEASE_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
readonly RELEASE_DIR="${RELEASES_DIR}/${RELEASE_ID}"

release_complete=false

cleanup() {
  if [[ "${release_complete}" != "true" && -d "${RELEASE_DIR}" ]]; then
    rm -rf -- "${RELEASE_DIR}"
  fi
}
trap cleanup EXIT

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command not found: $1"
}

require_root_secret_file() {
  local file="$1"
  local owner mode

  [[ -f "${file}" ]] || fail "Missing root-controlled environment file: ${file}"
  owner="$(stat -c '%u' "${file}")"
  mode="$(stat -c '%a' "${file}")"

  [[ "${owner}" == "0" ]] || fail "${file} must be owned by root"
  (( (8#${mode} & 8#077) == 0 )) || fail "${file} must not be accessible by group or other users"
}

require_value() {
  local name="$1"
  [[ -n "${!name:-}" ]] || fail "${name} must be set"
}

[[ "${EUID}" -eq 0 ]] || fail "Run this script as root"

for command in corepack curl node readlink runuser systemctl; do
  require_command "${command}"
done
[[ -x /usr/bin/node ]] || fail "The systemd unit requires Node.js at /usr/bin/node"

for source_path in \
  package.json \
  pnpm-lock.yaml \
  pnpm-workspace.yaml \
  tsconfig.json \
  tsconfig.build.json \
  src \
  deploy/settlecheck.service; do
  [[ -e "${SOURCE_DIR}/${source_path}" ]] || fail "Source checkout is missing ${source_path}"
done

require_root_secret_file "${RUNTIME_ENV_FILE}"

if ! getent group "${APP_GROUP}" >/dev/null; then
  groupadd --system "${APP_GROUP}"
fi

if ! id "${APP_USER}" >/dev/null 2>&1; then
  useradd \
    --system \
    --gid "${APP_GROUP}" \
    --home-dir "${APP_ROOT}" \
    --shell /usr/sbin/nologin \
    "${APP_USER}"
fi
usermod \
  --gid "${APP_GROUP}" \
  --home "${APP_ROOT}" \
  --shell /usr/sbin/nologin \
  "${APP_USER}"

install -d -o "${APP_USER}" -g "${APP_GROUP}" -m 0750 "${APP_ROOT}"
install -d -o "${APP_USER}" -g "${APP_GROUP}" -m 0750 \
  "${APP_ROOT}/.cache" \
  "${APP_ROOT}/.cache/node" \
  "${COREPACK_CACHE}"
chown -R "${APP_USER}:${APP_GROUP}" "${COREPACK_CACHE}"
install -d -o root -g root -m 0755 "${RELEASES_DIR}"
install -d -o "${APP_USER}" -g "${APP_GROUP}" -m 0750 "${RELEASE_DIR}"

install -o "${APP_USER}" -g "${APP_GROUP}" -m 0644 \
  "${SOURCE_DIR}/package.json" \
  "${SOURCE_DIR}/pnpm-lock.yaml" \
  "${SOURCE_DIR}/pnpm-workspace.yaml" \
  "${SOURCE_DIR}/tsconfig.json" \
  "${SOURCE_DIR}/tsconfig.build.json" \
  "${RELEASE_DIR}/"
cp -a "${SOURCE_DIR}/src" "${RELEASE_DIR}/"
chown -R "${APP_USER}:${APP_GROUP}" "${RELEASE_DIR}/src"

run_pnpm() {
  (
    cd "${RELEASE_DIR}"
    exec runuser --user "${APP_USER}" -- \
      env -i \
        HOME="${APP_ROOT}" \
        COREPACK_HOME="${COREPACK_CACHE}" \
        PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
      corepack pnpm "$@"
  )
}

run_pnpm install --frozen-lockfile
run_pnpm build
run_pnpm prune --prod --ignore-scripts

# Load runtime configuration only after dependency scripts and the build finish.
# Do not export it: systemd reads the file independently for the service.
# shellcheck disable=SC1090
source "${RUNTIME_ENV_FILE}"

for name in \
  NODE_ENV PORT DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME \
  DATABASE_POOL_MAX DB_ALLOW_PUBLIC_KEY_RETRIEVAL; do
  require_value "${name}"
done

[[ "${NODE_ENV}" == "production" ]] || fail "NODE_ENV must be production"
[[ "${DB_ALLOW_PUBLIC_KEY_RETRIEVAL}" == "false" ]] || \
  fail "DB_ALLOW_PUBLIC_KEY_RETRIEVAL must be false in production"
[[ "${PORT}" =~ ^[0-9]+$ ]] && (( PORT >= 1 && PORT <= 65535 )) || \
  fail "PORT must be an integer from 1 through 65535"
[[ "${DB_PORT}" =~ ^[0-9]+$ ]] && (( DB_PORT >= 1 && DB_PORT <= 65535 )) || \
  fail "DB_PORT must be an integer from 1 through 65535"
[[ "${DATABASE_POOL_MAX}" =~ ^[0-9]+$ ]] && (( DATABASE_POOL_MAX >= 1 )) || \
  fail "DATABASE_POOL_MAX must be a positive integer"

install -o root -g root -m 0644 "${SOURCE_DIR}/deploy/settlecheck.service" "${SERVICE_FILE}"
systemctl daemon-reload
systemctl enable settlecheck.service >/dev/null

previous_release=""
if [[ -L "${CURRENT_LINK}" ]]; then
  previous_release="$(readlink -f "${CURRENT_LINK}")"
elif [[ -e "${CURRENT_LINK}" ]]; then
  fail "${CURRENT_LINK} exists but is not a symbolic link"
fi

health_url="http://127.0.0.1:${PORT}/health"

wait_for_health() {
  for _attempt in $(seq 1 15); do
    if curl --fail --silent --max-time 2 "${health_url}" >/dev/null; then
      return 0
    fi
    sleep 2
  done

  return 1
}

rollback_activation() {
  local reason="$1"

  if [[ -n "${previous_release}" && -d "${previous_release}" ]]; then
    ln -sfnT "${previous_release}" "${CURRENT_LINK}"
    if systemctl restart settlecheck.service && wait_for_health; then
      fail "${reason}; restored previous release ${previous_release}"
    fi
    fail "${reason}; restored previous release link, but rollback validation failed"
  fi

  fail "${reason}; no previous release exists to restore"
}

ln -sfnT "${RELEASE_DIR}" "${CURRENT_LINK}"
release_complete=true
if ! systemctl restart settlecheck.service; then
  rollback_activation "SettleCheck service restart failed"
fi

if ! wait_for_health; then
  systemctl status settlecheck.service --no-pager >&2 || true
  rollback_activation "Health check failed: ${health_url}"
fi

echo "Deployed ${RELEASE_DIR} and verified ${health_url}"
