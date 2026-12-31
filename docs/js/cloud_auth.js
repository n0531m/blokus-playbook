// Lazy Firebase Auth (Google Sign-In) + Cloud API helper.
// Loaded only when running on the Cloud Run backend with /api/config available;
// silently inert on GitHub Pages / offline PWA.

const FIREBASE_VERSION = '11.6.0';
const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/unauthorized-domain',
]);

export class CloudAuthClient {
  constructor({ onUserChange } = {}) {
    this.onUserChange = onUserChange;
    this.config = null;
    this.auth = null;
    this.authMod = null;
    this.user = null;
    this.initPromise = null;
    this.needsStandaloneLink = false;
  }

  /** Fetch public Firebase config from same-origin /api/config; returns null when unavailable. */
  async loadConfig() {
    try {
      const res = await fetch('/api/config', { cache: 'no-store' });
      if (!res.ok) return null;
      const cfg = await res.json();
      if (!cfg?.apiKey || !cfg?.projectId || !cfg?.appId) return null;
      this.config = cfg;
      return cfg;
    } catch {
      return null;
    }
  }

  async ensureInitialized() {
    if (this.auth) return this.auth;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      if (!this.config) await this.loadConfig();
      if (!this.config) return null;
      const appMod = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`);
      const authMod = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`);
      const app = appMod.getApps()[0] || appMod.initializeApp(this.config);
      this.auth = authMod.getAuth(app);
      this.authMod = authMod;
      authMod.onAuthStateChanged(this.auth, (user) => {
        this.user = user || null;
        this.onUserChange?.(this.user);
      });
      return this.auth;
    })();
    try {
      return await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  /** Sign in with Google popup (normalizing 127.0.0.1 -> localhost per Firebase Auth rules). */
  async signIn() {
    const url = new URL(window.location.href);
    if (url.hostname === '127.0.0.1') {
      url.hostname = 'localhost';
      window.location.replace(url.toString());
      return null;
    }
    const auth = await this.ensureInitialized();
    if (!auth) throw new Error('Cloud auth unavailable');
    const provider = new this.authMod.GoogleAuthProvider();
    try {
      const cred = await this.authMod.signInWithPopup(auth, provider);
      this.needsStandaloneLink = false;
      this.user = cred.user;
      this.onUserChange?.(this.user);
      return cred.user;
    } catch (err) {
      const code = err?.code || '';
      if (POPUP_FALLBACK_CODES.has(code) || (typeof window !== 'undefined' && window.self !== window.top)) {
        this.needsStandaloneLink = true;
      }
      throw err;
    }
  }

  async signOut() {
    if (!this.auth || !this.authMod) return;
    await this.authMod.signOut(this.auth);
    this.user = null;
    this.onUserChange?.(null);
  }

  async getIdToken({ promptIfSignedOut = false } = {}) {
    await this.ensureInitialized();
    if (!this.user && promptIfSignedOut) {
      await this.signIn();
    }
    if (!this.user) return null;
    return this.user.getIdToken();
  }

  async apiFetch(url, { method = 'GET', body = null, requireAuth = true } = {}) {
    const headers = {};
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (requireAuth) {
      const token = await this.getIdToken({ promptIfSignedOut: true });
      if (!token) throw new Error('Sign in required');
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(url, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }
}
