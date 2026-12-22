// The device experiment and packaged importer use the same extension RP.
import { createImportPasskey } from '@/modules/welcome/eternl/registration';
export { checkOrigin, explicitPrf } from '@/modules/welcome/eternl/registration';
declare const __GERO_DEV__: boolean;
export const makeTestPasskey = (wallet: string, usb: boolean) => createImportPasskey(wallet, usb, __GERO_DEV__);
