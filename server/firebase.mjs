// Firebase Admin (Auth + Firestore Enterprise) and Cloud Storage initializer.
// Loads ADC automatically on Cloud Run; degrades cleanly (features disabled) if unconfigured locally.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { Storage } from '@google-cloud/storage';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

export function loadPublicFirebaseConfig() {
  const cfgPath = path.join(repoRoot, 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (!raw.projectId || !raw.apiKey || !raw.appId) return null;
    return {
      apiKey: raw.apiKey,
      authDomain: raw.authDomain,
      projectId: raw.projectId,
      storageBucket: raw.storageBucket,
      messagingSenderId: raw.messagingSenderId,
      appId: raw.appId,
      firestoreDatabaseId: raw.firestoreDatabaseId || process.env.FIRESTORE_DATABASE_ID || 'blokus-playbook-db',
    };
  } catch {
    return null;
  }
}

export function initCloudServices() {
  const webConfig = loadPublicFirebaseConfig();
  const databaseId = process.env.FIRESTORE_DATABASE_ID || webConfig?.firestoreDatabaseId || '';
  const fixtureBucket = process.env.FIXTURE_BUCKET || '';

  if (!webConfig || !databaseId) {
    return { webConfig: null, auth: null, db: null, bucket: null, bucketName: '' };
  }

  let app;
  try {
    app = getApps()[0] || initializeApp({
      credential: applicationDefault(),
      projectId: webConfig.projectId,
    });
  } catch (err) {
    console.warn('[firebase] Admin SDK disabled:', err?.message || err);
    return { webConfig, auth: null, db: null, bucket: null, bucketName: '' };
  }

  let auth = null;
  let db = null;
  let bucket = null;
  try {
    auth = getAuth(app);
    db = getFirestore(app, databaseId);
  } catch (err) {
    console.warn('[firebase] Auth/Firestore unavailable:', err?.message || err);
  }
  if (fixtureBucket) {
    try {
      bucket = new Storage({ projectId: webConfig.projectId }).bucket(fixtureBucket);
    } catch (err) {
      console.warn('[gcs] Storage bucket unavailable:', err?.message || err);
    }
  }
  return { webConfig, auth, db, bucket, bucketName: fixtureBucket };
}

export function makeAuthMiddleware(verifyTokenFn) {
  return async function requireAuth(req, res, next) {
    if (!verifyTokenFn) {
      res.status(503).json({ error: 'auth_unavailable' });
      return;
    }
    const header = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(header);
    if (!m) {
      res.status(401).json({ error: 'auth_required' });
      return;
    }
    try {
      const decoded = await verifyTokenFn(m[1].trim());
      if (!decoded || !decoded.uid) {
        res.status(401).json({ error: 'invalid_token' });
        return;
      }
      req.user = { uid: decoded.uid, email: decoded.email || null };
      next();
    } catch {
      res.status(401).json({ error: 'invalid_token' });
    }
  };
}
