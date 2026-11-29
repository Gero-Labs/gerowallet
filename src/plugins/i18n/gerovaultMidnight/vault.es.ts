/**
 * GeroVault on Midnight, the vaults home, the vault screen and its tabs (src/modules/gerovault/midnight/vault/): Spanish (neutral Latin American, tu).
 *
 * - Keys start with `gerovaultMidnight.vault.`.
 * - Spread once into `es.ts`: add keys here, never there.
 * - `vault.us.ts` and `vault.de.ts` carry the same keys (`i18n.parity.spec.ts`).
 * - Data only, literal strings: `scripts/i18n-compiler.mjs` reads this file without running it.
 */
export default {
  'gerovaultMidnight.vault.funding.reason.NOT_ACCEPTED': 'Aún no aceptaste esta bóveda. Revísala y acéptala antes de depositar.',
  'gerovaultMidnight.vault.funding.reason.NETWORK_CLOSED': 'Las bóvedas de Midnight aún no están disponibles en esta red.',
  'gerovaultMidnight.vault.funding.reason.BUILD_UNKNOWN': 'Esta bóveda usa una versión del contrato que Gero no reconoce en esta red.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_DEPLOYING': 'Esta bóveda todavía se está configurando en la red.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_INCOMPLETE': 'La configuración de esta bóveda aún no terminó.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_TEMPORARY': 'Esta bóveda fue recuperada. Mueve sus fondos a una bóveda nueva en lugar de agregar más.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_MOVED': 'Los fondos de esta bóveda se movieron a una bóveda nueva. Deposita allí.',
  'gerovaultMidnight.vault.funding.reason.STATE_UNAVAILABLE': 'Gero no pudo leer esta bóveda desde la red, así que no puede revisarla. Vuelve a intentarlo cuando tengas conexión.',
  'gerovaultMidnight.vault.funding.reason.STATE_OTHER_VAULT': 'Lo que Gero leyó de la red pertenece a otra bóveda. Vuelve a revisar.',
  'gerovaultMidnight.vault.funding.reason.STATE_UNDECODED': 'Gero no puede leer el contrato de esta dirección como una bóveda de su versión.',
  'gerovaultMidnight.vault.funding.reason.STATE_NETWORK_MISMATCH': 'El contrato de esta dirección se configuró para otra red.',
  'gerovaultMidnight.vault.funding.reason.BUILD_NOT_MATCHED': 'El contrato de esta dirección no es la versión del contrato que esta bóveda debería usar.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_MISSING': 'Una parte del contrato de la bóveda aún no está en la red.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_MISMATCHED': 'Una parte del contrato de la bóveda en la red es distinta de la versión que Gero revisó.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_UNEXPECTED': 'El contrato de la bóveda en la red tiene una operación que la versión revisada no tiene.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_INTERIM': 'Por ahora, solo quien configuró esta bóveda puede cambiar su contrato. Eso pasa a los propietarios cuando termine la configuración.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_TEMPORARY': 'Después de la recuperación, los propietarios anteriores aún pueden cambiar este contrato. Mueve los fondos a una bóveda nueva.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_DRIFT': 'Las claves que pueden cambiar este contrato no coinciden con las claves y la cantidad de aprobaciones de los propietarios.',
  'gerovaultMidnight.vault.funding.reason.NOT_VERIFIED': 'No verificaste los propietarios ni la configuración de esta bóveda en este dispositivo.',
  'gerovaultMidnight.vault.funding.reason.CONFIG_CHANGED': 'Los propietarios o la configuración de esta bóveda ya no son los que verificaste en este dispositivo. Vuelve a verificarlos.',
  'gerovaultMidnight.vault.funding.reason.RECOVERY_PENDING': 'Hay una recuperación pendiente. Si se completa, los propietarios propuestos controlarán esta bóveda y todo lo que contiene. Podrás depositar de nuevo cuando se cancele o venza.',
  'gerovaultMidnight.vault.funding.reason.FIRST_PAYOUT_PENDING': 'Hasta que los propietarios hagan un primer pago desde esta bóveda, puede guardar como máximo 10 NIGHT.',
  'gerovaultMidnight.vault.funding.block.NOT_ACCEPTED': 'No aceptada en este dispositivo',
  'gerovaultMidnight.vault.funding.block.UNKNOWN_BUILD': 'Versión del contrato no reconocida',
  'gerovaultMidnight.vault.funding.block.NOT_READY': 'No está lista',
  'gerovaultMidnight.vault.funding.block.TEMPORARY': 'Bóveda recuperada',
  'gerovaultMidnight.vault.funding.block.UPGRADE_KEYS_OUT_OF_STEP': 'Las claves para cambiar el contrato no coinciden con los propietarios',
  'gerovaultMidnight.vault.funding.block.NOT_VERIFIED_HERE': 'No verificada en este dispositivo',
  'gerovaultMidnight.vault.funding.block.RECOVERY_PENDING': 'Recuperación pendiente',
  'gerovaultMidnight.vault.funding.block.FIRST_PAYOUT_PENDING': 'Esperando un primer pago',
};
