<template>
  <header class="governance-nav">
    <div class="governance-nav__heading">
      <component :is="path === GOVERNANCE_HOME ? 'h1' : 'div'" class="t-display">
        {{ $t('navigation.governance') }}
      </component>
      <RouterLink
        v-if="showRegistration"
        :to="GOVERNANCE_REGISTER"
        class="governance-nav__register"
      >
        <v-icon size="18" aria-hidden="true">mdi-shield-account-outline</v-icon>
        {{ $t(registeredHint === true ? 'navigation.myDRep' : 'navigation.becomeDRep') }}
      </RouterLink>
    </div>

    <nav class="governance-nav__links glass-panel" :aria-label="$t('navigation.governance')">
      <RouterLink
        v-for="tab in GOVERNANCE_TABS"
        :key="tab.link"
        v-slot="{ href, navigate }"
        :to="tab.link"
        custom
      >
        <a
          class="governance-nav__link"
          :href="href"
          :aria-current="path === tab.link ? 'page' : activeTab === tab.link ? 'location' : undefined"
          @click="navigate"
        >
          <v-icon size="20" aria-hidden="true">{{ tab.icon }}</v-icon>
          <span class="governance-nav__label">{{ $t(tab.titleKey) }}</span>
          <span class="governance-nav__compact">{{ $t(tab.compactKey) }}</span>
        </a>
      </RouterLink>
    </nav>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { useOwnDRep } from '@/modules/governance/composables/useOwnDRep';
import featureFlagsStore from '@/stores/featureFlagsStore';
import { activeGovernanceTab, GOVERNANCE_HOME, GOVERNANCE_REGISTER, GOVERNANCE_TABS } from './governanceNav';

const props = defineProps<{ path: string }>();
const activeTab = computed(() => activeGovernanceTab(props.path));
// Reuse wallet history and any existing directory result without initiating a lookup.
const { registeredHint } = useOwnDRep();
// My governance has its own controls, and the registration page belongs to that tab.
const showRegistration = computed(() =>
  activeTab.value !== GOVERNANCE_HOME &&
  featureFlagsStore.isGovernanceEnabled() && featureFlagsStore.isGovernanceVotingEnabled(),
);
</script>

<style scoped>
.governance-nav {
  container-type: inline-size;
  margin: var(--g-s-4) var(--g-s-4) 0;
}

.governance-nav__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-1) var(--g-s-3);
  /* The registration link's height, kept on My governance, which has no link: the tabs stay put between pages. */
  min-height: 44px;
  margin-bottom: var(--g-s-3);
}

.governance-nav__heading .t-display {
  margin: 0;
  line-height: 1.25;
}

.governance-nav__links {
  display: flex;
  width: fit-content;
  max-width: 100%;
  padding: var(--g-s-1);
  gap: var(--g-s-1);
  border-radius: var(--g-r-card);
}

.governance-nav__link,
.governance-nav__register {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--g-s-2);
  min-height: 44px;
  padding: var(--g-s-2) var(--g-s-4);
  border-radius: var(--g-r-control);
  color: var(--g-text-1);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.governance-nav__register {
  color: var(--g-text-2);
  padding-inline: var(--g-s-2);
}

.governance-nav .v-icon {
  color: var(--g-accent);
}

.governance-nav a:not([aria-current]):hover {
  background: var(--g-hairline-2);
}

.governance-nav a:focus-visible {
  outline: 2px solid var(--g-accent);
  outline-offset: -2px;
}

.governance-nav__link[aria-current] {
  background: color-mix(in srgb, var(--g-accent) 16%, transparent);
  color: var(--g-accent);
  box-shadow: inset 0 -2px var(--g-accent);
}

.governance-nav__compact {
  display: none;
}

@container (max-width: 640px) {
  .governance-nav__heading .t-display { font-size: 24px; }
  .governance-nav__links {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    width: 100%;
  }
  .governance-nav__link {
    padding-inline: var(--g-s-1);
    gap: var(--g-s-1);
  }
  .governance-nav__label { display: none; }
  .governance-nav__compact { display: inline; }
}

@container (max-width: 420px) {
  .governance-nav__link {
    flex-direction: column;
    font-size: 13px;
  }
}
</style>
