#!/usr/bin/env bash
set -euo pipefail

# Restore GithubStarsManager `/app/data` backup into either an isolated rehearsal
# volume (recommended first) or the target production volume.
#
# Usage:
#   ./scripts/restore.sh --archive backups/gsm-data-XXXX.tar.gz --target-volume gsm_rehearsal_data
#   ./scripts/restore.sh --archive backups/gsm-data-XXXX.tar.gz --target-volume github_stars_manager_data --confirm-production

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ARCHIVE=""
TARGET_VOLUME=""
CONFIRM_PRODUCTION="false"
PROD_VOLUME="${GSM_DATA_VOLUME:-github_stars_manager_data}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --archive)
      ARCHIVE="$2"
      shift 2
      ;;
    --target-volume)
      TARGET_VOLUME="$2"
      shift 2
      ;;
    --confirm-production)
      CONFIRM_PRODUCTION="true"
      shift
      ;;
    -h|--help)
      echo "Usage: $0 --archive FILE --target-volume VOLUME [--confirm-production]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${ARCHIVE}" || -z "${TARGET_VOLUME}" ]]; then
  echo "Error: --archive and --target-volume are required." >&2
  exit 1
fi

if [[ ! -f "${ARCHIVE}" ]]; then
  echo "Error: archive not found: ${ARCHIVE}" >&2
  exit 1
fi

CHECKSUM="${ARCHIVE}.sha256"
if [[ -f "${CHECKSUM}" ]]; then
  echo "[restore] Verifying SHA-256 checksum..."
  (cd "$(dirname "${ARCHIVE}")" && sha256sum -c "$(basename "${CHECKSUM}")")
else
  echo "[restore] Warning: checksum file ${CHECKSUM} not found; proceeding without checksum verification." >&2
fi

if [[ "${TARGET_VOLUME}" == "${PROD_VOLUME}" && "${CONFIRM_PRODUCTION}" != "true" ]]; then
  echo "Refusing to overwrite production volume '${PROD_VOLUME}' without --confirm-production." >&2
  echo "Tip: restore to an isolated rehearsal volume first (e.g. --target-volume gsm_restore_drill)." >&2
  exit 1
fi

if [[ "${TARGET_VOLUME}" == "${PROD_VOLUME}" ]]; then
  if (cd "${DEPLOY_DIR}" && docker compose ps --status running --services | grep -qx "app"); then
    echo "Error: stop the running app container first ('docker compose stop app') before restoring production volume." >&2
    exit 1
  fi
fi

ARCHIVE_ABS="$(cd "$(dirname "${ARCHIVE}")" && pwd)/$(basename "${ARCHIVE}")"
ARCHIVE_DIR="$(dirname "${ARCHIVE_ABS}")"
ARCHIVE_BASE="$(basename "${ARCHIVE_ABS}")"

docker volume create "${TARGET_VOLUME}" >/dev/null

echo "[restore] Restoring ${ARCHIVE_BASE} into volume '${TARGET_VOLUME}'..."
docker run --rm \
  -e ARCHIVE_BASE="${ARCHIVE_BASE}" \
  -v "${TARGET_VOLUME}:/data" \
  -v "${ARCHIVE_DIR}:/backup:ro" \
  alpine:3.21 \
  sh -eu -c 'find /data -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -xzf "/backup/${ARCHIVE_BASE}" -C /data && chown -R 1000:1000 /data'

echo "[restore] Restore complete into volume '${TARGET_VOLUME}'."
echo "[restore] Ensure ENCRYPTION_KEY matches the key used when the archive was created."
