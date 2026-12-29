import { getDomain } from 'tldts';

export interface DappOriginParts {
  /** `https://`, or empty when the request names no URL ("CIP-45"). */
  scheme: string;
  /** Subdomain, trailing dot included. */
  sub: string;
  /** The registrable domain: the part that identifies the site. */
  root: string;
  /** `:8443`, or empty for the scheme's default port. */
  port: string;
  /** Punycode or non-ASCII labels, the classic homograph spoof. */
  suspicious: boolean;
}

/**
 * The parts of a requesting site's origin, for display. Scheme and port are part of what the user
 * approves: http://app.example and https://app.example:8443 are different sites from
 * https://app.example, so none of the three may read the same.
 */
export function dappOriginParts(input: string): DappOriginParts {
  let host = input || '';
  let scheme = '';
  let port = '';
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(host)) {
    try {
      const url = new URL(host);
      host = url.hostname;
      scheme = `${url.protocol}//`;
      port = url.port ? `:${url.port}` : '';
    } catch { /* not a URL after all: show it as it came */ }
  }
  const root = (host && getDomain(host)) || host;
  const sub = host.endsWith(root) ? host.slice(0, host.length - root.length) : '';
  const suspicious = host.split('.').some((label) => label.startsWith('xn--')) || /[^\x20-\x7E]/.test(host);
  return { scheme, sub, root, port, suspicious };
}
