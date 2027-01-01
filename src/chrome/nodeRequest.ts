export interface NodeRequest {
  url?: unknown;
  method?: string;
  body?: string;
  authToken?: string;
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Fetch options for a request to an SPO node monitor.
 *
 * A token or a body (KES rotation sends the cold key) may only travel over
 * https, or to this machine. Redirects are refused for those requests, because
 * a redirect could pass the body on to another address.
 */
export function buildNodeRequest({ url, method, body, authToken }: NodeRequest): RequestInit {
  let parsed: URL;
  try {
    parsed = new URL(typeof url === 'string' ? url : '');
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Invalid URL');

  const post = method === 'POST';
  if (!post && !authToken) return {};
  if (parsed.protocol !== 'https:' && !LOCAL_HOSTS.includes(parsed.hostname)) {
    throw new Error('Refusing to send private data over an insecure connection');
  }

  const headers: Record<string, string> = {};
  if (post) headers['Content-Type'] = 'application/json';
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  return { ...(post && { method: 'POST', ...(body && { body }) }), redirect: 'error', headers };
}
