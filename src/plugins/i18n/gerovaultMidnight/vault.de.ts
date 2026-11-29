/**
 * GeroVault on Midnight, the vaults home, the vault screen and its tabs (src/modules/gerovault/midnight/vault/): German (Sie).
 *
 * - Keys start with `gerovaultMidnight.vault.`.
 * - Spread once into `de.ts`: add keys here, never there.
 * - `vault.us.ts` and `vault.es.ts` carry the same keys (`i18n.parity.spec.ts`).
 * - Data only, literal strings: `scripts/i18n-compiler.mjs` reads this file without running it.
 */
export default {
  'gerovaultMidnight.vault.funding.reason.NOT_ACCEPTED': 'Sie haben diesen Tresor noch nicht angenommen. Prüfen Sie ihn und nehmen Sie ihn an, bevor Sie einzahlen.',
  'gerovaultMidnight.vault.funding.reason.NETWORK_CLOSED': 'Midnight-Tresore sind in diesem Netzwerk noch nicht verfügbar.',
  'gerovaultMidnight.vault.funding.reason.BUILD_UNKNOWN': 'Dieser Tresor nutzt eine Vertragsversion, die Gero in diesem Netzwerk nicht kennt.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_DEPLOYING': 'Dieser Tresor wird im Netzwerk noch eingerichtet.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_INCOMPLETE': 'Die Einrichtung dieses Tresors ist noch nicht abgeschlossen.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_TEMPORARY': 'Dieser Tresor wurde wiederhergestellt. Verschieben Sie sein Guthaben in einen neuen Tresor, statt weiter einzuzahlen.',
  'gerovaultMidnight.vault.funding.reason.LIFECYCLE_MOVED': 'Das Guthaben dieses Tresors wurde in einen neuen Tresor verschoben. Zahlen Sie dort ein.',
  'gerovaultMidnight.vault.funding.reason.STATE_UNAVAILABLE': 'Gero konnte diesen Tresor nicht aus dem Netzwerk lesen und kann ihn daher nicht prüfen. Versuchen Sie es erneut, wenn Sie online sind.',
  'gerovaultMidnight.vault.funding.reason.STATE_OTHER_VAULT': 'Was Gero aus dem Netzwerk gelesen hat, gehört zu einem anderen Tresor. Prüfen Sie erneut.',
  'gerovaultMidnight.vault.funding.reason.STATE_UNDECODED': 'Gero kann den Vertrag an dieser Adresse nicht als Tresor seiner Version lesen.',
  'gerovaultMidnight.vault.funding.reason.STATE_NETWORK_MISMATCH': 'Der Vertrag an dieser Adresse wurde für ein anderes Netzwerk eingerichtet.',
  'gerovaultMidnight.vault.funding.reason.BUILD_NOT_MATCHED': 'Der Vertrag an dieser Adresse ist nicht die Vertragsversion, die dieser Tresor nutzen sollte.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_MISSING': 'Ein Teil des Tresorvertrags ist noch nicht im Netzwerk.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_MISMATCHED': 'Ein Teil des Tresorvertrags im Netzwerk weicht von der Version ab, die Gero geprüft hat.',
  'gerovaultMidnight.vault.funding.reason.VERIFIER_KEYS_UNEXPECTED': 'Der Tresorvertrag im Netzwerk hat eine Funktion, die die geprüfte Version nicht hat.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_INTERIM': 'Nur die Person, die diesen Tresor eingerichtet hat, kann seinen Vertrag noch ändern. Das geht an die Eigentümer über, sobald die Einrichtung abgeschlossen ist.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_TEMPORARY': 'Nach der Wiederherstellung können die bisherigen Eigentümer diesen Vertrag noch ändern. Verschieben Sie das Guthaben in einen neuen Tresor.',
  'gerovaultMidnight.vault.funding.reason.AUTHORITY_DRIFT': 'Die Schlüssel, die diesen Vertrag ändern können, entsprechen nicht den Schlüsseln und der Anzahl der Freigaben der Eigentümer.',
  'gerovaultMidnight.vault.funding.reason.NOT_VERIFIED': 'Sie haben die Eigentümer und Einstellungen dieses Tresors auf diesem Gerät nicht überprüft.',
  'gerovaultMidnight.vault.funding.reason.CONFIG_CHANGED': 'Die Eigentümer oder Einstellungen dieses Tresors sind nicht mehr die, die Sie auf diesem Gerät überprüft haben. Überprüfen Sie sie erneut.',
  'gerovaultMidnight.vault.funding.reason.RECOVERY_PENDING': 'Eine Wiederherstellung steht aus. Wenn sie durchgeht, verfügen die vorgeschlagenen Eigentümer über diesen Tresor und alles darin. Sie können wieder einzahlen, sobald sie abgebrochen wurde oder abgelaufen ist.',
  'gerovaultMidnight.vault.funding.reason.FIRST_PAYOUT_PENDING': 'Bis die Eigentümer eine erste Auszahlung aus diesem Tresor gemacht haben, kann er höchstens 10 NIGHT enthalten.',
  'gerovaultMidnight.vault.funding.block.NOT_ACCEPTED': 'Auf diesem Gerät nicht angenommen',
  'gerovaultMidnight.vault.funding.block.UNKNOWN_BUILD': 'Vertragsversion nicht erkannt',
  'gerovaultMidnight.vault.funding.block.NOT_READY': 'Nicht bereit',
  'gerovaultMidnight.vault.funding.block.TEMPORARY': 'Wiederhergestellter Tresor',
  'gerovaultMidnight.vault.funding.block.UPGRADE_KEYS_OUT_OF_STEP': 'Schlüssel für Vertragsänderungen passen nicht zu den Eigentümern',
  'gerovaultMidnight.vault.funding.block.NOT_VERIFIED_HERE': 'Auf diesem Gerät nicht überprüft',
  'gerovaultMidnight.vault.funding.block.RECOVERY_PENDING': 'Wiederherstellung steht aus',
  'gerovaultMidnight.vault.funding.block.FIRST_PAYOUT_PENDING': 'Wartet auf eine erste Auszahlung',
};
