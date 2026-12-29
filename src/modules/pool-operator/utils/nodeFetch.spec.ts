import { beforeEach, describe, expect, it, vi } from 'vitest';

const { send, store } = vi.hoisted(() => ({
  send: vi.fn(),
  store: { nodes: [] as { url: string; authToken?: string }[] },
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: send } }));
vi.mock('@/stores/poolOperatorStore', () => ({ poolOperatorStore: store }));

import { MissingNodeTokenError, nodeFetch, rotateKesOnNode } from './nodeFetch';

const URL_A = 'https://a.example';
const KEY = 'ab'.repeat(32);

describe('rotateKesOnNode', () => {
  beforeEach(() => {
    send.mockReset().mockResolvedValue({ data: { success: true, body: { success: true, steps: ['done'] } } });
    store.nodes = [{ url: URL_A, authToken: 'tok' }, { url: 'https://b.example' }];
  });

  it("sends the node's own token with the request", async () => {
    await expect(rotateKesOnNode(URL_A, KEY)).resolves.toEqual({ success: true, steps: ['done'] });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].data).toEqual({
      url: `${URL_A}/kes-rotate`,
      timeout: 60000,
      method: 'POST',
      body: JSON.stringify({ coldKeyHex: KEY }),
      authToken: 'tok',
    });
  });

  it('sends nothing when the node has no token', async () => {
    await expect(rotateKesOnNode('https://b.example', KEY)).rejects.toBeInstanceOf(MissingNodeTokenError);
    await expect(rotateKesOnNode(`${URL_A}.other.test`, KEY)).rejects.toBeInstanceOf(MissingNodeTokenError);
    expect(send).not.toHaveBeenCalled();
  });

  it('passes on a failure from the node', async () => {
    send.mockResolvedValue({ data: { success: false, error: 'Node request failed (HTTP 401)' } });
    await expect(rotateKesOnNode(URL_A, KEY)).rejects.toThrow('HTTP 401');
  });

  it('leaves plain reads as they were', async () => {
    await nodeFetch('https://b.example/status', 8000);
    expect(send.mock.calls[0][0].data).toEqual({ url: 'https://b.example/status', timeout: 8000, authToken: undefined });
  });
});
