import { extractHtmlFromGmailPayload, gmailHeaders, parseMyInvestorHtml, verifyGmailMessage } from './parser.js';

const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
let tokenClient = null;
let accessToken = null;

function loadGoogleIdentity() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-google-identity]');
    if (existing) {
      if (existing.dataset.failed === 'true') return reject(new Error('No se pudo cargar Google Identity Services. Comprueba la conexión.'));
      if (existing.dataset.loaded === 'true' && !globalThis.google?.accounts?.oauth2) return reject(new Error('Google Identity Services no está disponible'));
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', () => reject(new Error('No se pudo cargar Google Identity Services')), { once: true });
      setTimeout(() => {
        if (globalThis.google?.accounts?.oauth2) resolve();
        else reject(new Error('Google Identity Services no respondió. Comprueba la conexión.'));
      }, 12000);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.googleIdentity = 'true';
    script.onload = resolve;
    script.onerror = () => reject(new Error('No se pudo cargar Google Identity Services'));
    document.head.appendChild(script);
  });
}

async function apiFetch(path, options = {}) {
  if (!accessToken) throw new Error('Conecta primero con Gmail');
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (response.status === 401) {
    accessToken = null;
    throw new Error('La autorización de Gmail ha caducado. Vuelve a conectar.');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `Error de Gmail (${response.status})`);
  return payload;
}

async function ensureLabel(labelName) {
  const labels = await apiFetch('/labels');
  const existing = (labels.labels || []).find((label) => label.name === labelName);
  if (existing) return existing.id;
  const created = await apiFetch('/labels', {
    method: 'POST',
    body: JSON.stringify({ name: labelName, labelListVisibility: 'labelShow', messageListVisibility: 'show' })
  });
  return created.id;
}

async function listMessageIds(query) {
  const ids = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ q: query, maxResults: '100' });
    if (pageToken) params.set('pageToken', pageToken);
    const result = await apiFetch(`/messages?${params}`);
    ids.push(...(result.messages || []).map((message) => message.id));
    pageToken = result.nextPageToken || '';
  } while (pageToken);
  return ids;
}

async function getMessage(id) {
  return apiFetch(`/messages/${encodeURIComponent(id)}?format=full`);
}

export const gmail = {
  get connected() { return Boolean(accessToken); },

  async connect(clientId) {
    if (!clientId) throw new Error('Configura primero el Client ID de Google');
    await loadGoogleIdentity();
    return new Promise((resolve, reject) => {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: (response) => {
          if (response.error) return reject(new Error(response.error_description || response.error));
          accessToken = response.access_token;
          resolve(response);
        },
        error_callback: (error) => reject(new Error(error.message || 'No se pudo completar la autorización'))
      });
      tokenClient.requestAccessToken({ prompt: accessToken ? '' : 'consent' });
    });
  },

  disconnect() {
    if (accessToken && globalThis.google?.accounts?.oauth2) google.accounts.oauth2.revoke(accessToken, () => {});
    accessToken = null;
    tokenClient = null;
  },

  async preview({ query, labelName, existingReferences = new Set(), onProgress = () => {} }) {
    const labelId = await ensureLabel(labelName);
    const ids = await listMessageIds(query);
    const items = [];
    for (let index = 0; index < ids.length; index += 1) {
      onProgress(index + 1, ids.length);
      const message = await getMessage(ids[index]);
      const authentication = verifyGmailMessage(message.payload);
      if (!authentication.valid) {
        items.push({ messageId: message.id, valid: false, error: authentication.reason, selected: false });
        continue;
      }
      try {
        const html = extractHtmlFromGmailPayload(message.payload);
        const headers = gmailHeaders(message.payload);
        const parsed = parseMyInvestorHtml(html, { subject: headers.subject || '' });
        const reference = parsed.operation.sourceReference;
        const existing = Boolean(reference && existingReferences.has(reference));
        items.push({
          messageId: message.id,
          labelId,
          ...parsed,
          existing,
          selected: parsed.valid,
          warning: authentication.warning || null
        });
      } catch (error) {
        items.push({ messageId: message.id, valid: false, error: error.message, selected: false });
      }
    }
    return { items, labelId, total: ids.length };
  },

  async applyLabel(messageId, labelId) {
    return apiFetch(`/messages/${encodeURIComponent(messageId)}/modify`, {
      method: 'POST', body: JSON.stringify({ addLabelIds: [labelId], removeLabelIds: [] })
    });
  }
};
