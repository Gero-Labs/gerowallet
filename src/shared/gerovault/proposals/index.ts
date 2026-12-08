/**
 * `gero-vault/v1` proposals (`PROTOCOL.md`): the pure core. Rooms, frames, wraps, sealed parts,
 * chunking, the receiver checks and the lifecycle. No storage, no network, no clock of its own.
 */
export * from './constants';
export * from './room';
export * from './frame';
export * from './envelope';
export * from './seal';
export * from './payloads';
export * from './build';
export * from './receive';
export * from './lifecycle';
export * from './activity';
