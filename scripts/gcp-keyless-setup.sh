#!/usr/bin/env bash
# Agent Conclave: keyless Vercel OIDC -> Google Workload Identity Federation.
# Run in Google Cloud Shell (or local gcloud) signed in as shawn@iteratori.io.
# Creates NO keys and links NO billing. If any command demands billing/Blaze, stop.
set -u

PROJECT_ID="agent-conclave"
PROJECT_NUMBER="104119305145"
SA="conclave-server@agent-conclave.iam.gserviceaccount.com"
SUBJECT="owner:shawn-shiobaras-projects:project:agent-conclave:environment:production"

echo "Account: $(gcloud config get-value account 2>/dev/null)"
echo "Project: $PROJECT_ID ($PROJECT_NUMBER)"

gcloud services enable iam.googleapis.com sts.googleapis.com iamcredentials.googleapis.com --project="$PROJECT_ID" || exit 1

gcloud iam service-accounts describe "$SA" --project="$PROJECT_ID" >/dev/null 2>&1 || \
  gcloud iam service-accounts create conclave-server --project="$PROJECT_ID" --display-name="Agent Conclave server (keyless)" || exit 1

gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" --role="roles/datastore.user" --condition=None >/dev/null || exit 1
echo "datastore.user granted"

gcloud iam workload-identity-pools describe vercel --project="$PROJECT_ID" --location=global >/dev/null 2>&1 || \
  gcloud iam workload-identity-pools create vercel --project="$PROJECT_ID" --location=global --display-name=Vercel || exit 1

gcloud iam workload-identity-pools providers describe vercel --project="$PROJECT_ID" --location=global --workload-identity-pool=vercel >/dev/null 2>&1 || \
  gcloud iam workload-identity-pools providers create-oidc vercel --project="$PROJECT_ID" --location=global --workload-identity-pool=vercel --display-name=Vercel --issuer-uri="https://oidc.vercel.com/shawn-shiobaras-projects" --attribute-mapping="google.subject=assertion.sub" --attribute-condition="assertion.sub == '$SUBJECT'" || exit 1

gcloud iam service-accounts add-iam-policy-binding "$SA" --project="$PROJECT_ID" --role="roles/iam.workloadIdentityUser" --member="principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/vercel/subject/$SUBJECT" >/dev/null || exit 1

echo
echo "=== Verify ==="
gcloud iam workload-identity-pools providers describe vercel --project="$PROJECT_ID" --location=global --workload-identity-pool=vercel
gcloud iam service-accounts get-iam-policy "$SA" --project="$PROJECT_ID"
echo "DONE keyless setup"
