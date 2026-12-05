#!/usr/bin/env bash
# Build locally with Docker and deploy the image to Cloud Run.
# Prereqs: Docker running; `gcloud auth configure-docker asia-southeast1-docker.pkg.dev`;
# Secret Manager secret `gemini-api-key` exists and the Cloud Run runtime service account can access it.
set -euo pipefail
PROJECT_ID="${PROJECT_ID:-justbuildlah26sin-6606}"
REGION="${REGION:-asia-southeast1}"
SERVICE="${SERVICE:-hush}"
TAG="$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M%S)"
IMG="${REGION}-docker.pkg.dev/${PROJECT_ID}/cloud-run-source-deploy/${SERVICE}:${TAG}"
docker build --platform linux/amd64 -t "$IMG" .
docker push "$IMG"
gcloud run deploy "$SERVICE" --project "$PROJECT_ID" --image "$IMG" --region "$REGION" \
  --allow-unauthenticated --min-instances 0 --max-instances 2 --concurrency 20 --cpu 1 --memory 512Mi \
  --timeout 300 --set-secrets GEMINI_API_KEY=gemini-api-key:latest \
  --set-env-vars HUSH_MODEL=gemini-4-carbon,HUSH_BACKUP_MODEL=gemini-4-hydrogen,HUSH_MEDIA_RES=LOW,ENABLE_RECORDER=0,HUSH_MAX_CALLS=1000 --quiet
gcloud run services describe "$SERVICE" --project "$PROJECT_ID" --region "$REGION" --format 'value(status.url)'
