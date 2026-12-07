const PATH = 'ownership/runtime/native-frame.html';
const HOST = 'io.gerowallet.ownership';
const unavailable = () => new Error('nativeUnavailable');

// The packaged, script-free page owns just this connection. Destroying its
// browsing context also closes native messaging if the caller is interrupted.
export async function openNativeFrame(signal: AbortSignal): Promise<{ port: chrome.runtime.Port; close: () => void }> {
  if (signal.aborted || typeof document === 'undefined' || !document.body) throw unavailable();
  let origin: string;
  let url: string;
  try {
    origin = 'chrome-extension://' + chrome.runtime.id;
    url = chrome.runtime.getURL(PATH);
    if (document.location.origin !== origin || url !== origin + '/' + PATH) throw unavailable();
  } catch { throw unavailable(); }

  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.src = url;
  return new Promise((resolve, reject) => {
    let closed = false;
    let port: chrome.runtime.Port | undefined;
    const timer = setTimeout(() => { close(); reject(new Error('timeout')); }, 15_000);
    function stopLoading() {
      clearTimeout(timer);
      frame.removeEventListener('load', loaded);
      frame.removeEventListener('error', fail);
    }
    function close() {
      if (closed) return;
      closed = true;
      stopLoading();
      signal.removeEventListener('abort', fail);
      try { port?.disconnect(); } catch { /* The host may already have exited. */ }
      frame.remove();
    }
    function fail() {
      close();
      reject(unavailable());
    }
    function checkedWindow() {
      const child = frame.contentWindow as (Window & { chrome: typeof chrome }) | null;
      if (!frame.isConnected || !child || child.location.origin !== origin || child.location.href !== url
        || child.chrome.runtime.id !== chrome.runtime.id) throw unavailable();
      return child;
    }
    async function loaded() {
      try {
        const page = checkedWindow().document;
        const allowed = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
        if (closed || signal.aborted || !allowed) return fail();
        // A WindowProxy can survive a navigation while permission is pending.
        const child = checkedWindow();
        if (child.document !== page) return fail();
        const connection = child.chrome.runtime.connectNative(HOST);
        if (closed) { connection.disconnect(); return; }
        port = connection;
        stopLoading();
        resolve({ port, close });
      } catch { fail(); }
    }
    signal.addEventListener('abort', fail, { once: true });
    frame.addEventListener('load', loaded, { once: true });
    frame.addEventListener('error', fail, { once: true });
    try { document.body.append(frame); } catch { fail(); }
  });
}
