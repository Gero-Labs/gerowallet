/**
 * The GeroVault proposal requests (`vaultProposalMessages.ts`), answered by the background with
 * `proposalService.ts`. Built from an injected service so they are tested as behaviour;
 * `background.ts` registers each with `app.addToOptions` (extension pages only).
 *
 * Every answer is `{ success: true, result }` or `{ success: false, error, details? }` (`error:
 * 'throttled'` with `retryAfterMs` during a spending-password back-off), and `sendResponse` runs
 * exactly once on every path. `request.data` is never logged: it may hold the spending password or
 * a PassKey wallet's root key bytes, which are passed on and never kept.
 * The service checks every argument again; a page sends only what the user chose.
 */
import { SENDER, TARGET } from '@/chrome/config';
import { UnlockThrottledError } from '@/chrome/unlockGuards';
import type { ProposalService } from '@/services/vaultProposals/proposalService';
import type { VaultProposalMessage } from './vaultProposalMessages';

interface Request {
  readonly id?: unknown;
  readonly data?: unknown;
}

type SendResponse = (response: { id: unknown; data: Record<string, unknown>; target: string; sender: string }) => void;
type Data = Record<string, unknown>;

export const VAULT_PROPOSAL_ROUTES: Readonly<Record<VaultProposalMessage, (service: ProposalService, data: Data) => Promise<unknown>>> = {
  GEROVAULT_PROPOSAL_LIST: (s, d) => s.list({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_PROPOSAL_SYNC: (s, d) => s.sync({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_PROPOSAL_GET: (s, d) => s.get({ walletId: d['walletId'], vaultId: d['vaultId'], proposalId: d['proposalId'] }),
  GEROVAULT_PROPOSAL_PROPOSE: (s, d) => s.propose({ walletId: d['walletId'], vaultId: d['vaultId'], bundle: d['bundle'], memo: d['memo'], reference: d['reference'], hints: d['hints'], witnessFile: d['witnessFile'], rebuiltFrom: d['rebuiltFrom'] }),
  GEROVAULT_PROPOSAL_SIGN: (s, d) => s.sign({ walletId: d['walletId'], vaultId: d['vaultId'], proposalId: d['proposalId'], txId: d['txId'], password: d['password'], privateKeyBytes: d['privateKeyBytes'], witnessFile: d['witnessFile'] }),
  GEROVAULT_PROPOSAL_ADD_WITNESS: (s, d) => s.addWitness({ walletId: d['walletId'], vaultId: d['vaultId'], proposalId: d['proposalId'], witnessFile: d['witnessFile'] }),
  GEROVAULT_PROPOSAL_REJECT: (s, d) => s.reject({ walletId: d['walletId'], vaultId: d['vaultId'], proposalId: d['proposalId'], reason: d['reason'] }),
  GEROVAULT_PROPOSAL_CANCEL: (s, d) => s.cancel({ walletId: d['walletId'], vaultId: d['vaultId'], proposalId: d['proposalId'] }),
  GEROVAULT_PROPOSAL_SUBMITTED: (s, d) => s.markSubmitted({ walletId: d['walletId'], vaultId: d['vaultId'], proposalId: d['proposalId'] }),
  GEROVAULT_PROPOSAL_ANNOUNCE_DREP_KEY: (s, d) => s.announceDRepKey({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_PROPOSAL_LEAVE: (s, d) => s.leave({ walletId: d['walletId'], vaultId: d['vaultId'], keepRecords: d['keepRecords'] }),
  GEROVAULT_PROPOSAL_ACTIVITY: (s, d) => s.activity({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_PROPOSAL_EXPORT_ACTIVITY: (s, d) => s.exportActivity({ walletId: d['walletId'], vaultId: d['vaultId'], memos: d['memos'] }),
  GEROVAULT_PROPOSAL_NOTES: (s, d) => s.notes({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_PROPOSAL_ADD_NOTE: (s, d) => s.addNote({ walletId: d['walletId'], vaultId: d['vaultId'], txId: d['txId'], text: d['text'], reference: d['reference'] }),
  GEROVAULT_PROPOSAL_ADDRESS_BOOK_GET: (s, d) => s.addressBook({ walletId: d['walletId'], vaultId: d['vaultId'], sync: d['sync'] }),
  GEROVAULT_PROPOSAL_ADDRESS_BOOK_SET: (s, d) => s.setAddressBookEntry({ walletId: d['walletId'], vaultId: d['vaultId'], address: d['address'], label: d['label'] }),
  GEROVAULT_PROPOSAL_ADDRESS_BOOK_REMOVE: (s, d) => s.removeAddressBookEntry({ walletId: d['walletId'], vaultId: d['vaultId'], address: d['address'] }),
};

/** One message's handler. `service` is resolved per request (the worker builds it lazily). */
export function vaultProposalHandler(method: VaultProposalMessage, service: () => Promise<ProposalService>) {
  return async (request: Request, sendResponse: SendResponse): Promise<true> => {
    const reply = (data: Record<string, unknown>) => sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
    try {
      const data = (request.data && typeof request.data === 'object' ? request.data : {}) as Data;
      const result = await VAULT_PROPOSAL_ROUTES[method](await service(), data);
      reply({ success: true, result });
    } catch (error) {
      if (error instanceof UnlockThrottledError) {
        reply({ success: false, error: 'throttled', retryAfterMs: error.retryAfterMs });
        return true;
      }
      const code = (error as { code?: unknown } | null)?.code;
      const details = (error as { details?: unknown } | null)?.details;
      // The wallet's signing flow names its refusal in `detail` (a string): passed on as it is.
      const detail = (error as { detail?: unknown } | null)?.detail;
      reply({
        success: false,
        error: typeof code === 'string' ? code : 'SERVER',
        ...(details && typeof details === 'object' ? { details: JSON.parse(JSON.stringify(details)) as unknown } : {}),
        ...(typeof detail === 'string' ? { detail } : {}),
      });
    }
    return true;
  };
}
