import { read, write } from './storage.js';
import type { OAuthClientProvider, OAuthClientMetadata, StoredOAuthClientInformation, StoredOAuthTokens } from '@modelcontextprotocol/client';

const MSG = 'chatshow-oauth';

export interface OAuthOptions {
  /** Client ID Metadata Document URL (CIMD). Without one, the SDK falls back to dynamic registration. */
  clientMetadataUrl?: string;
  /** Defaults to the current page; that page must call `handleOAuthCallback()` (the element does this itself). */
  redirectUrl?: string;
  clientName?: string;
}

/**
 * Browser OAuth provider: state lives in localStorage per server, authorization runs in a popup
 * the user opens with a click (popups need a user gesture), and the callback page posts the
 * redirect params back to us.
 */
export class PopupOAuthProvider implements OAuthClientProvider {
  /** Set when the server needs the user to authorize; the UI shows a button that calls `authorize()`. */
  pendingUrl?: URL;
  clientMetadataUrl?: string;
  private key: string;
  private redirect: string;

  constructor(serverUrl: string, private opts: OAuthOptions = {}) {
    this.key = `chatshow:oauth:${serverUrl}`;
    this.clientMetadataUrl = opts.clientMetadataUrl;
    this.redirect = opts.redirectUrl ?? (globalThis.location ? location.origin + location.pathname : 'http://localhost/'); // ponytail: no browser sign-in outside the page
  }

  private get store(): Record<string, any> { return read(this.key, {}); }
  private set(k: string, v: unknown) { write(this.key, { ...this.store, [k]: v }); }

  get redirectUrl() { return this.redirect; }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: this.opts.clientName ?? 'chatshow', redirect_uris: [this.redirect],
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
    } as OAuthClientMetadata;
  }
  state() { const s = crypto.randomUUID(); this.set('state', s); return s; }
  clientInformation() { return this.store.client as StoredOAuthClientInformation | undefined; }
  saveClientInformation(c: StoredOAuthClientInformation) { this.set('client', c); }
  tokens() { return this.store.tokens as StoredOAuthTokens | undefined; }
  saveTokens(t: StoredOAuthTokens) { this.set('tokens', t); }
  saveCodeVerifier(v: string) { this.set('verifier', v); }
  codeVerifier() { return this.store.verifier as string; }
  redirectToAuthorization(url: URL) { this.pendingUrl = url; }
  clear() { write(this.key, undefined); }

  /** Opens the popup (call from a click handler) and resolves with the callback params once the user finishes. */
  authorize(): Promise<URLSearchParams> {
    const url = this.pendingUrl;
    if (!url) return Promise.reject(new Error('No authorization pending'));
    const popup = window.open(url, MSG, 'popup,width=520,height=720');
    if (!popup) return Promise.reject(new Error('Popup blocked'));
    return new Promise((resolve, reject) => {
      const onMsg = (e: MessageEvent) => {
        if (e.origin !== location.origin || e.data?.type !== MSG) return;
        window.removeEventListener('message', onMsg);
        const params = new URLSearchParams(e.data.search);
        if (params.get('state') !== this.store.state) return reject(new Error('OAuth state mismatch'));
        if (params.get('error')) return reject(new Error(params.get('error_description') ?? params.get('error')!));
        this.pendingUrl = undefined;
        resolve(params);
      };
      window.addEventListener('message', onMsg);
    });
  }
}

/**
 * Call on the redirect page. Returns true if this window is one of our OAuth popups (it then closes itself).
 * Only popups we opened (window name) are touched, so the host page's own OAuth callbacks are left alone.
 */
export function handleOAuthCallback(): boolean {
  if (typeof window === 'undefined' || window.name !== MSG || !window.opener || !/[?&](code|error)=/.test(location.search)) return false;
  window.opener.postMessage({ type: MSG, search: location.search }, location.origin);
  window.close();
  return true;
}
