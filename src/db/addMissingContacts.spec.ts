// Imported contacts never overwrite a saved one, whatever the page believed was saved.
import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { addMissingContacts, addOrUpdateContact, getDb } from './wallet-db';

it('adds only the contacts whose address is not saved', async () => {
  const id = 971_001;
  await addOrUpdateContact(id, { name: 'Alice', address: 'a1' });
  expect(await addMissingContacts(id, [{ name: 'Mallory', address: 'a1' }, { name: 'Bob', address: 'b1' }])).toEqual([{ name: 'Bob', address: 'b1' }]);
  const rows = await (await getDb(id)).table('contacts').toArray();
  expect(rows.map((row) => [row.address, row.name])).toEqual([['a1', 'Alice'], ['b1', 'Bob']]);
});
