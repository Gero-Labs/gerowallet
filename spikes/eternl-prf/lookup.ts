// Virtual Chromium test. No wallet ID, stored credential or backup.
import { checkOrigin, createImportPasskey, explicitPrf } from '@/modules/welcome/eternl/registration';

const routes = [
  { name: 'Browser defaults', id: false, hints: false },
  { name: 'Transport hints only', id: false, hints: true },
  { name: 'Relying party ID only', id: true, hints: false },
  { name: 'Both options', id: true, hints: true },
];

async function compare() {
  const scope = 'lookup-check-' + crypto.randomUUID();
  const { device, authData, resident } = await createImportPasskey(
    scope,
    false,
    true,
    undefined,
    'Gero virtual lookup'
  );
  await checkOrigin(authData);
  if (resident === false) throw Error('Not a discoverable credential');
  const hints = device.webAuthnTransports;
  if (hints?.length !== 1 || hints[0] !== 'internal') throw Error('Missing virtual platform transport');

  for (const route of routes) {
    const row = document.createElement('li');
    document.querySelector('ol')!.append(row);
    row.textContent = route.name + ' · Pending';
    // Use one credential, one PRF input and fresh challenges. The shared helper
    // validates the enrolled credential, origin, user verification and PRF size.
    const proof = await explicitPrf(
      { ...device, webAuthnTransports: route.hints ? hints : null },
      scope,
      undefined,
      route.id
    );
    new Uint8Array(proof).fill(0);
    row.textContent = route.name + ' · Verified';
  }
}

const start = document.querySelector('button')!;
start.onclick = async () => {
  start.disabled = true;
  try {
    await compare();
    document.body.dataset['state'] = 'done';
  } catch {
    document.body.dataset['state'] = 'stopped';
  }
};
start.disabled = false;
