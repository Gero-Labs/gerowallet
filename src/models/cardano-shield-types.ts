export interface TxScanResponse {
  domainRisk: DappRisk;
  addressRisk: DappRisk;
  receivingRisk: boolean;
  score: DappScore;
  /** Why, when Cardano Shield says so. Read it through `shieldReasons()`: codes unknown here are possible. */
  reasons?: ScanReason[];
}

export interface ScanReason {
  code: string;
  /** Percentage of the wallet's value the reason is about, when it is about one. */
  share?: number;
}

export enum DappRisk {
  unknown,
  whitelist,
  blacklist ,
  suspicious ,
  timeout ,
}

export enum DappScore {
  low,
  medium,
  high,
}

export interface TxScanRequest {
  cborHex: string,
  toAddress: string,
  fromAddress: string,
  url: string,
  /** Positions of the outputs that pay an address this wallet derived itself (`ownOutputPositions()`). */
  ownOutputs?: number[]
}

export enum ReportType {
  transaction,
  website
}

export enum ReportLabel {
  safe,
  scam
}
