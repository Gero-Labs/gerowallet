/**
 * What a tax read is about. Nexus's wallet is a mainnet stake address and every address carrying
 * that stake part: a vault's is its stake script's reward address (`stake17…`), an account's its
 * stake key's (`stake1u…`).
 */

/** Which kind of wallet the Tax view is on: the copy and the file name follow it. */
export type TaxSubject = 'vault' | 'account';

/** A wallet the Tax view can read. */
export interface TaxWallet {
  /** Stable id: a vault id, or a wallet record's id. */
  readonly id: string;
  /** Already safe to show. */
  readonly name: string;
  readonly stakeAddress: string;
}

/** The wallet on screen: as a `TaxWallet`, with its network and no stake address off mainnet. */
export interface TaxOwnWallet {
  readonly id: string;
  /** Already safe to show. */
  readonly name: string;
  readonly network: string | undefined;
  readonly stakeAddress: string | undefined;
}
