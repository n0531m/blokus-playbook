#!/usr/bin/env python3
"""Pull uploaded real-photo vision fixtures from Firestore + Cloud Storage into tests/fixtures/photos/.

Requires gcloud authenticated against noted-trail-489613-k5 (or the project in firebase-applet-config.json).
Example:
  python3 scripts/pull_fixtures.py --out tests/fixtures/photos
"""
import argparse
import json
import os
import subprocess
import urllib.request
from pathlib import Path


def run(cmd):
    return subprocess.check_output(cmd, text=True).strip()


def load_config():
    cfg_path = Path("firebase-applet-config.json")
    if cfg_path.exists():
        return json.loads(cfg_path.read_text())
    return {"projectId": "noted-trail-489613-k5", "firestoreDatabaseId": "blokus-playbook-db"}


def decode_firestore_value(v):
    if "stringValue" in v:
        return v["stringValue"]
    if "integerValue" in v:
        return int(v["integerValue"])
    if "doubleValue" in v:
        return float(v["doubleValue"])
    if "booleanValue" in v:
        return v["booleanValue"]
    if "arrayValue" in v:
        return [decode_firestore_value(x) for x in v["arrayValue"].get("values", [])]
    if "mapValue" in v:
        return {k: decode_firestore_value(x) for k, x in v["mapValue"].get("fields", {}).items()}
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default=None)
    ap.add_argument("--database", default=None)
    ap.add_argument("--out", default="tests/fixtures/photos")
    args = ap.parse_args()

    cfg = load_config()
    project = args.project or cfg["projectId"]
    database = args.database or cfg.get("firestoreDatabaseId", "blokus-playbook-db")
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    token = os.environ.get("CLOUDSDK_AUTH_ACCESS_TOKEN") or run(["gcloud", "auth", "print-access-token", "--quiet"])
    url = f"https://firestore.googleapis.com/v1/projects/{project}/databases/{database}/documents/fixtures?pageSize=100"
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {token}",
        "x-goog-user-project": project,
    })
    with urllib.request.urlopen(req) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    docs = data.get("documents", [])
    if not docs:
        print("No fixtures found in Firestore.")
        return

    for doc in docs:
        fid = doc["name"].split("/")[-1]
        fields = {k: decode_firestore_value(v) for k, v in doc.get("fields", {}).items()}
        gcs_uri = fields.get("gcsUri", "")
        if not gcs_uri.startswith("gs://"):
            continue
        ext = os.path.splitext(gcs_uri)[1] or ".png"
        img_name = f"cloud-{fid}{ext}"
        img_path = out_dir / img_name
        meta_path = out_dir / f"cloud-{fid}.json"
        if not img_path.exists():
            subprocess.check_call([
                "gcloud", "storage", "cp", gcs_uri, str(img_path),
                f"--project={project}", f"--billing-project={project}", "--quiet",
            ])
        meta = {
            "image": img_name,
            "corners": fields.get("corners", []),
            "grid": fields.get("grid", []),
            "satThreshold": fields.get("satThreshold", 0.28),
            "source": fields.get("source", "photo"),
            "note": fields.get("note", ""),
        }
        meta_path.write_text(json.dumps(meta, indent=2) + "\n")
        print(f"Saved {meta_path}")


if __name__ == "__main__":
    main()
