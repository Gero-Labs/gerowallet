import { reactive } from 'vue';

export type QuickActionDialog ='BUY' | 'SEND' | 'RECEIVE' | 'SWAP' | 'PERPETUALS' | null;

/** `sendAddress`: the recipient the Send dialog opens with (a vault's Deposit), null for an empty one. */
const state = reactive({ activeDialog: null as QuickActionDialog, sendAddress: null as string | null });

export function useQuickActionDialogs() {
  const openDialog = (dialog: QuickActionDialog) => {
    state.sendAddress = null;
    state.activeDialog = dialog;
  };

  const closeDialog = () => {
    state.activeDialog = null;
    state.sendAddress = null;
  };

  const openBuyDialog = () => openDialog('BUY');
  /** Opens Send, with `address` as its first recipient when given. */
  const openSendDialog = (address?: string) => {
    openDialog('SEND');
    // Only a string: a handler bound without parentheses would hand in its click event.
    state.sendAddress = typeof address === 'string' && address ? address : null;
  };
  const openReceiveDialog = () => openDialog('RECEIVE');
  const openSwapDialog = () => openDialog('SWAP');

  return {
    state,
    openDialog,
    closeDialog,
    openBuyDialog,
    openSendDialog,
    openReceiveDialog,
    openSwapDialog,
  };
}
