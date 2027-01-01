import { Blockchain, Network } from '@/models/types';
import { isPaymentAddress } from '@/chrome/serialization';
import i18n from '@/plugins/i18n';
import { validateBitcoinAddress } from '@/chains/bitcoin/bitcoinKeyManager';
import { isValidSilentPaymentAddress } from '@/chains/bitcoin/silentPayments';

export default {
  name: (value: string) => {
    return /^[\p{L} ,.'-]+$/u.test(value) || (i18n.t('common.invalidName') as string);
  },
  minCharacters: (min: number) => {
    return (value: string) => value.length >= min || (i18n.t('common.minimumCharacters', { min }) as string);
  },
  oneOrMoreNumbers: (value: string) => {
    return /\d/.test(value) || (i18n.t('common.oneOrMoreNumbersRequired') as string);
  },
  containCapital: (value: string) => {
    return /[A-Z]/.test(value) || (i18n.t('common.shouldContainCapital') as string);
  },
  containLowerCase: (value: string) => {
    return /[a-z]/.test(value) || (i18n.t('common.shouldContainLowerCase') as string);
  },
  spaceNotAllowed: (value: string) => {
    return !/\s/.test(value) || (i18n.t('common.shouldNotContainSpace') as string);
  },
  containSpecialCharacter: (value: string) => {
    return /[`!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~]/.test(value) || (i18n.t('common.shouldContainSpecialChar') as string);
  },
  maxCharacters: (max: number) => {
    return (value: string) => value.length <= max || (i18n.t('common.maxCharacters', { max }) as string);
  },
  required: () => {
    return (value: string) => !!value || (i18n.t('common.fieldRequired') as string);
  },
  recipientRules(chain: string, network: string) {
    // A Bitcoin wallet's contacts and recipients are Bitcoin addresses of its own network
    // (tb1… on Testnet4); the Cardano check below refused every one of them. A silent payment
    // address (BIP-352, sp1… / tsp1…) of its network counts too.
    if (chain === Blockchain.BITCOIN) {
      return (value: string) => (!!value && (validateBitcoinAddress(value, network) || isValidSilentPaymentAddress(value, network)))
        || (i18n.t('common.invalidPaymentAddress') as string);
    }
    if (network === Network.MAINNET) {
      if (chain === Blockchain.CARDANO) {
        return (value: string) => (value && (isPaymentAddress(value) || (value.startsWith('$') && value.length > 1))) || (i18n.t('common.invalidPaymentAddress') as string);
      } else {
        return (value: string) => (value && isPaymentAddress(value)) || (i18n.t('common.invalidPaymentAddress') as string);
      }
    } else {
      return (value: string) => (value && isPaymentAddress(value)) || (i18n.t('common.invalidPaymentAddress') as string);
    }
  },
  paymentAddress: (test: Boolean) => {
    return (value: string) => (test ? value.startsWith('addr_test1') : value.startsWith('addr1') || value.startsWith('DdzFF')) || (i18n.t('common.invalidPaymentAddress') as string);
  },
  paymentAddressOrAdaHandle: () => {
    return (value: string) => (value && (value.startsWith('addr1') || value.startsWith('DdzFF') || (value.startsWith('$') && value.length > 1))) || (i18n.t('common.invalidPaymentAddress') as string);
  },
  phone: () => {
    return (value: string) => {
      if (!value) return true; // Allow empty if not required
      // Remove all non-digit characters to count digits
      const digitsOnly = value.replace(/\D/g, '');
      // Check if it has between 10-15 digits and only contains valid characters
      const validFormat = /^[\d\s\-+()]+$/.test(value);
      const validLength = digitsOnly.length >= 10 && digitsOnly.length <= 15;
      return (validFormat && validLength) || (i18n.t('common.invalidPhoneNumber') as string);
    };
  },
};
