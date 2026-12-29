import { describe, expect, it } from 'vitest';
import { buildNodeRequest } from './nodeRequest';

describe('buildNodeRequest', () => {
  it('refuses to send a body or a token over plain http to another machine', () => {
    for (const url of ['http://10.0.0.5:12799/kes-rotate', 'http://localhost.example/kes-rotate']) {
      expect(() => buildNodeRequest({ url, method: 'POST', body: '{}' })).toThrow('insecure connection');
      expect(() => buildNodeRequest({ url, authToken: 'tok' })).toThrow('insecure connection');
    }
  });

  it('allows https and this machine', () => {
    for (const url of ['https://node.example/x', 'http://localhost:12799/x', 'http://127.0.0.1:12799/x', 'http://[::1]:12799/x']) {
      expect(buildNodeRequest({ url, method: 'POST', body: '{}', authToken: 'tok' })).toEqual({
        method: 'POST',
        body: '{}',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
      });
    }
  });

  it('still allows a plain read without a token', () => {
    expect(buildNodeRequest({ url: 'http://10.0.0.5:12799/status' })).toEqual({});
  });

  it('rejects anything that is not an http(s) URL', () => {
    for (const url of [undefined, 5, 'nope', 'file:///etc/hosts']) {
      expect(() => buildNodeRequest({ url })).toThrow('Invalid URL');
    }
  });
});
