#!/usr/bin/env bash
set -euo pipefail

# Consistent backup for GithubStarsManager `/app/data` volume on host `1o`.
# Stops the container briefly (never `down -v`), creates a compressed tar archive
# of the data volume plus SHA-256 checksum, and restarts the container.
#
# Usage:
#   ./scripts/backup.sh [--backup-dir /opt/github-stars-manager/backups] [--no-stop]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BACKUP_DIR="${DEPLOY_DIR}/backups"
VOLUME_NAME="${GSM_DATA_VOLUME:-github_stars_manager_data}"
STOP_CONTAINER="true"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup-dir)
      BACKUP_DIR="$2"
      shift 2
      ;;
    --volume)
      VOLUME_NAME="$2"
      shift 2
      ;;
    --no-stop)
      STOP_CONTAINER="false"
      shift
      ;;
    -h|--help)
      echo "Usage: $0 [--backup-dir DIR] [--volume VOLUME_NAME] [--no-stop]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="${BACKUP_DIR}/gsm-data-${TIMESTAMP}.tar.gz"
CHECKSUM="${ARCHIVE}.sha256"

WAS_RUNNING="false"
cleanup() {
  if [[ "${STOP_CONTAINER}" == "true" && "${WAS_RUNNING}" == "true" ]]; then
    echo "[backup] Restarting container..."
    (cd "${DEPLOY_DIR}" && docker compose start app)
  fi
}
trap cleanup EXIT

if [[ "${STOP_CONTAINER}" == "true" ]]; then
  if (cd "${DEPLOY_DIR}" && docker compose ps --status running --services | grep -qx "app"); then
    WAS_RUNNING="true"
    echo "[backup] Stopping app container to flush SQLite WAL cleanly..."
    (cd "${DEPLOY_DIR}" && docker compose stop app)
  fi
fi

echo "[backup] Archiving volume '${VOLUME_NAME}' -> ${ARCHIVE}"
docker run --rm \
  -v "${VOLUME_NAME}:/data:ro" \
  -v "${BACKUP_DIR}:/backup" \
  alpine:3.21 \
  tar -czf "/backup/$(basename "${ARCHIVE}")" -C /data .

chmod 600 "${ARCHIVE}"
sha256sum "${ARCHIVE}" > "${CHECKSUM}"
chmod 600 "${CHECKSUM}"

echo "[backup] Completed: ${ARCHIVE}"
echo "[backup] Checksum:  $(cat "${CHECKSUM}")"
echo "[backup] Reminder:  Back up '${DEPLOY_DIR}/.env' (ENCRYPTION_KEY & API_SECRET) separately."
