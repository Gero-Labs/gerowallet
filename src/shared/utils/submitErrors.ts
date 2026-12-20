/**
 * Whether a failed submit says an input of the transaction is gone: the ledger's
 * `BadInputsUTxO`, or Ogmios's unknown-output-references rejection (code 3117, spent or never
 * existed). Matched on those names only, never on a number, so an unrelated amount in another
 * refusal cannot read as a spent input.
 */
export function isInputAlreadySpentError(message: string): boolean {
  return /BadInputsUTxO|unknownOutputReferences|unknown UTxO references?|already (?:been )?spent/i.test(message);
}
