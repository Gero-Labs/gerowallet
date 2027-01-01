import { computed, reactive } from 'vue';
import snackbar from '@/plugins/snackbar';
import { useTranslation } from '@/shared/composables/useTranslation';

// Keep the original localStorage keys for people who already opted out. The same keys in
// chrome.storage.session are shared by every extension page and expire on browser restart.
const keys = {
  drep: 'gero.recommendedDRep.hidden.v1',
  pool: 'gero.recommendedPool.hidden.v1',
};
type Kind = keyof typeof keys;
type Scope = Kind | 'both';
export type Dismissal = 'session' | 'permanent';
const kinds: Kind[] = ['drep', 'pool'];

function readPermanent(kind: Kind): boolean {
  try {
    return localStorage.getItem(keys[kind]) === '1';
  } catch {
    return false;
  }
}

const permanent = reactive({ drep: readPermanent('drep'), pool: readPermanent('pool') });
// Undefined keeps the suggestion off screen until the initial session read completes.
const session = reactive<Partial<Record<Kind, boolean>>>({});
const storage = typeof chrome !== 'undefined' ? chrome.storage : undefined;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    for (const kind of kinds) {
      if (event.key === null || event.key === keys[kind]) permanent[kind] = readPermanent(kind);
    }
  });
}

storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'session') return;
  for (const kind of kinds) {
    const change = changes[keys[kind]];
    if (change) session[kind] = change.newValue === true;
  }
});

async function readSession(): Promise<void> {
  let stored: Record<string, unknown> = {};
  try {
    if (storage?.session) stored = await storage.session.get(Object.values(keys));
  } catch {
    // Without extension storage, keep temporary dismissals in this page only.
  }
  // A change from another page may already have beaten this read.
  for (const kind of kinds) session[kind] ??= stored[keys[kind]] === true;
}
void readSession();

export function recommendationHidden(kind: Kind) {
  return computed(() => permanent[kind] || session[kind] !== false);
}

async function hideForSession(targets: Kind[]): Promise<void> {
  const changes: Record<string, boolean> = {};
  for (const kind of targets) {
    session[kind] = true;
    changes[keys[kind]] = true;
  }
  try {
    await storage?.session?.set(changes);
  } catch {
    // Keep it hidden on this page. Never persist a temporary choice to localStorage.
  }
}

const messages = {
  drep: 'governance.recommended.hiddenDRep',
  pool: 'governance.recommended.hiddenPool',
  both: 'governance.recommended.hiddenBoth',
};

/** One action for the joint line. A single suggestion never changes the other preference. */
export function useRecommendationDismissal(scope: Scope) {
  const { t } = useTranslation();
  const targets = scope === 'both' ? kinds : [scope];

  return function hide(duration: Dismissal = 'session'): void {
    if (duration !== 'permanent') {
      void hideForSession(targets);
      snackbar.showAction(t(messages[scope]), {
        label: t('governance.recommended.neverShow'),
        run: () => hide('permanent'),
      });
      return;
    }

    // All or nothing: after "could not save", no part of the choice may stay behind.
    const added: Kind[] = [];
    try {
      for (const kind of targets) {
        localStorage.setItem(keys[kind], '1');
        if (!permanent[kind]) added.push(kind);
      }
    } catch {
      for (const kind of added) localStorage.removeItem(keys[kind]);
      snackbar.setError(t('governance.recommended.saveFailed'));
      return;
    }
    for (const kind of targets) permanent[kind] = true;
  };
}

/** Simulate a fresh browser session in the component specs. */
export function resetRecommendationDismissalForTests(kind: Kind): void {
  permanent[kind] = readPermanent(kind);
  session[kind] = false;
}
