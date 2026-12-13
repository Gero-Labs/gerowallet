/**
 * "Copy link" for one place on screen (a cosigner's card, the QR dialog): a one-time link to paste
 * to someone without Gero yet (issue 1995).
 *
 * Copying again hands back the same link while it is still open: no new link, so no second
 * attestation on a hardware wallet and no second live link for the same person. A new one is made
 * only once that link was used, withdrawn or expired, or when the setup no longer lists it.
 *
 * The reuse is per place, never per setup: a link is not bound to a cosigner, so two cards sharing one
 * would let only the first of their two people join.
 */
import { ref, type Ref } from 'vue';
import type { LinkAnswer, SetupViewModel } from './inviteClient';

type CopiedLink = Pick<LinkAnswer, 'url' | 'expiresAt'> & Partial<Pick<LinkAnswer, 'joinTokenHash'>>;

interface CopyLinkFlow {
  readonly setup: Readonly<Ref<SetupViewModel | null>>;
  makeLink(kind: 'qr' | 'link'): Promise<CopiedLink | null>;
}

/** `last` while the setup still lists it as open and unexpired; otherwise null (make a new one). */
export function stillOpenLink(last: CopiedLink | null, setup: SetupViewModel | null | undefined, now: number): CopiedLink | null {
  if (!last?.joinTokenHash || last.expiresAt <= now) return null;
  const row = setup?.links.find(l => l.joinTokenHash === last.joinTokenHash);
  return row && row.kind === 'link' && row.state === 'open' && row.expiresAt > now ? last : null;
}

export function useCopyLink(flow: CopyLinkFlow) {
  const copying = ref(false);
  /** When the copied link expires (ms): shown as "Link copied, works for …". */
  const copied = ref<number | null>(null);
  let last: CopiedLink | null = null;

  async function copy(): Promise<void> {
    if (copying.value) return;
    copying.value = true;
    try {
      const link = stillOpenLink(last, flow.setup.value, Date.now()) ?? (await flow.makeLink('link'));
      if (!link) return;
      last = link;
      await navigator.clipboard?.writeText(link.url);
      copied.value = link.expiresAt;
    } finally {
      copying.value = false;
    }
  }

  return { copying, copied, copy };
}
