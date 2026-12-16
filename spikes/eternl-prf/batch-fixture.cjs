// Public, all-zero test vectors only. No wallet file or secrets as input.
// Never send funds to these accounts. Deterministic salts are for fixtures only.
const CSL = require('@emurgo/cardano-serialization-lib-nodejs');
const { bech32 } = require('bech32');
const crypto = require('node:crypto');
const encode = (prefix, bytes) => bech32.encode(prefix, bech32.toWords(bytes), 240);
function envelope(text, password, tag) {
  const salt = Buffer.alloc(32, tag);
  const nonce = Buffer.alloc(12, tag);
  const key = crypto.pbkdf2Sync(password, salt, 210012, 32, 'sha512');
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
  return Buffer.concat([salt, nonce, cipher.getAuthTag(), encrypted]).toString('hex');
}
const networkId = 'preview';
function sample(tag) {
  const root = CSL.Bip32PrivateKey.from_bip39_entropy(Buffer.alloc(tag === 1 ? 16 : 20), Buffer.alloc(0));
  const accountList = [0, 7].map(index => {
    const path = [1852, 1815, index];
    const account = path.reduce((parent, n) => parent.derive(0x80000000 + n), root);
    return { id: tag + '-' + index, path, pub: encode('xpub', account.to_public().as_bytes()), signType: 'mnemonic' };
  });
  const rootKey = {
    v: '2',
    pub: encode('xpub', root.to_public().as_bytes()),
    prv: envelope(encode('xprv', root.as_bytes()), 'TEST ONLY - spending ' + tag, tag),
  };
  return {
    wallet: { signType: 'mnemonic', networkId, accountList, rootKey },
    settings: { networkId, ...(tag === 1 ? { name: 'Everyday' } : {}), groupName: 'Group label' },
    accountList: accountList.map(account => ({ account, settings: { id: account.id, networkId } })),
  };
}
function batchFixture() {
  const first = sample(1);
  const data = {
    version: 'v2.3.5',
    network: networkId,
    wallets: [first, sample(2), first, { wallet: { signType: 'readonly' } }],
  };
  return Buffer.from('ETERNL_V2:' + envelope(JSON.stringify(data), 'TEST ONLY - synthetic file', 3));
}
// The hardware fixture contains only a public synthetic account.
function hardwareFixture() {
  const networkId = 'mainnet';
  const account = { ...sample(1).wallet.accountList[0], signType: 'ledger' };
  const record = {
    wallet: { signType: 'ledger', networkId, accountList: [account] },
    settings: { name: 'Travel Ledger', networkId },
    accountList: [{ account, settings: { id: account.id, networkId } }],
  };
  const document = { version: 'v2.3.5', network: networkId, wallets: [record, { wallet: { signType: 'mnemonic' } }] };
  return {
    publicKey: account.pub,
    file: Buffer.from('ETERNL_V2:' + envelope(JSON.stringify(document), 'TEST ONLY - synthetic file', 11)),
  };
}
module.exports = { batchFixture, hardwareFixture };
