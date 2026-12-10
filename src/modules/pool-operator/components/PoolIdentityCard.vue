<template>
  <div class="id-card liquid-glass">
    <div class="id-glow" />
    <div class="id-content">
      <v-avatar size="44" class="id-avatar" :class="{ 'id-avatar-placeholder': !poolIcon }">
        <v-img v-if="poolIcon" :src="poolIcon" />
        <v-icon v-else size="22" color="var(--g-text-3)">mdi-shield-star-outline</v-icon>
      </v-avatar>
      <div class="id-info">
        <div class="id-name-row">
          <span v-if="ticker" class="id-ticker">[{{ ticker }}]</span>
          <span class="id-name">{{ name }}</span>
        </div>
        <div class="id-pool-id" @click="$emit('copy-id')">
          {{ truncatedId }} <v-icon size="x-small" color="var(--g-text-3)">mdi-content-copy</v-icon>
        </div>
      </div>
      <div class="id-actions">
        <div class="id-status" :class="statusClass">
          <span class="id-status-dot" />
          {{ statusText }}
        </div>
        <v-tooltip location="bottom" v-if="isRegistered" >
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn v-bind="activatorProps" icon variant="text" size="x-small" class="id-action-btn id-update"  @click="$emit('update')">
              <v-icon size="15" color="var(--g-accent)">mdi-pencil-outline</v-icon>
            </v-btn>
          </template>
          <span>{{ $t('poolOperator.updatePool') }}</span>
        </v-tooltip>
        <v-tooltip location="bottom" v-if="isRegistered && !isRetiring" >
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn v-bind="activatorProps" icon variant="text" size="x-small" class="id-action-btn id-retire"  @click="$emit('retire')">
              <v-icon size="15" color="error">mdi-power</v-icon>
            </v-btn>
          </template>
          <span>{{ $t('poolOperator.retirePool') }}</span>
        </v-tooltip>
      </div>
    </div>

    <!-- Description + Live Metrics (inline) -->
    <div class="id-bottom" v-if="description || liveStake">
      <div v-if="description" class="id-desc">{{ description }}</div>
      <div v-if="liveStake" class="id-metrics">
        <span class="id-metric"><v-icon size="x-small" color="var(--g-text-3)" class="mr-1">mdi-chart-line</v-icon><i18n-t keypath="poolOperator.countLabel"><template #count><strong>{{ formatAdaShort(liveStake) }}</strong></template><template #label>{{ $t('poolOperator.liveStake') }}</template></i18n-t></span>
        <span class="id-metric"><v-icon size="x-small" color="var(--g-text-3)" class="mr-1">mdi-account-group</v-icon><i18n-t keypath="poolOperator.countLabel"><template #count><strong>{{ delegators?.toLocaleString() }}</strong></template><template #label>{{ $t('poolOperator.delegators') }}</template></i18n-t></span>
        <span class="id-metric"><v-icon size="x-small" color="var(--g-text-3)" class="mr-1">mdi-cube-outline</v-icon><i18n-t keypath="poolOperator.countLabel"><template #count><strong>{{ blocks?.toLocaleString() }}</strong></template><template #label>{{ $t('poolOperator.blocksProduced') }}</template></i18n-t></span>
        <span class="id-metric"><v-icon size="x-small" color="var(--g-text-3)" class="mr-1">mdi-trending-up</v-icon><i18n-t keypath="poolOperator.countLabel"><template #count><strong>{{ ros }}%</strong></template><template #label>{{ $t('poolOperator.ros') }}</template></i18n-t></span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  poolIcon?: string;
  ticker?: string;
  name: string;
  truncatedId: string;
  description?: string;
  statusClass: string;
  statusText: string;
  isRegistered: boolean;
  isRetiring: boolean;
  liveStake?: string | number;
  delegators?: number;
  blocks?: number;
  ros?: string;
}>();

defineEmits(['copy-id', 'update', 'retire']);

function formatAdaShort(lovelace: string | number): string {
  if (!lovelace) return '0';
  const ada = Number(lovelace) / 1_000_000;
  if (ada >= 1_000_000) return (ada / 1_000_000).toFixed(2) + 'M';
  if (ada >= 1_000) return (ada / 1_000).toFixed(0) + 'K';
  return ada.toLocaleString(undefined, { maximumFractionDigits: 0 });
}
</script>

<style scoped>
.id-card { position: relative; overflow: hidden; }

.id-glow {
  position: absolute; top: -30px; right: -30px; width: 120px; height: 120px;
  border-radius: 50%;
  pointer-events: none;
}

.id-content {
  display: flex; align-items: flex-start; gap: 14px; padding: 14px; position: relative; z-index: 1;
}

.id-avatar { border: 2px solid var(--g-hairline-2); background: var(--g-hairline-1); flex-shrink: 0; }
.id-avatar-placeholder { border-style: dashed; }

.id-info { flex: 1; min-width: 0; }
.id-name-row { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }

.id-ticker {
  font-size: 16px; font-weight: 800;
  color: var(--g-accent);
}

.id-name { font-size: 16px; font-weight: 600; color: var(--g-text-1); }

.id-pool-id {
  font-family: var(--g-font-mono); font-size: 11px; color: var(--g-text-3);
  cursor: pointer; transition: color var(--g-dur-fast); margin-top: 2px;
}
.id-pool-id:hover { color: var(--g-text-2); }

.id-actions { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }

.id-status {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px;
  border-radius: var(--g-r-sheet); font-size: 11px; font-weight: 600; white-space: nowrap;
}
.id-status-dot { width: 5px; height: 5px; border-radius: 50%; }

.status--active { background: var(--g-success-fill); color: var(--g-success); }
.status--active .id-status-dot { background: var(--g-success); animation: pulse 2s ease-in-out infinite; }
.status--retiring { background: var(--g-error-fill); color: var(--g-error); }
.status--retiring .id-status-dot { background: var(--g-error); }
.status--inactive { background: var(--g-hairline-1); color: var(--g-text-3); }
.status--inactive .id-status-dot { background: var(--g-text-3); }

@keyframes pulse { 0%,100% { opacity:1 } 50% { opacity:0.3 } }

.id-action-btn { width: 26px !important; height: 26px !important; transition: background-color var(--g-dur-fast); }
.id-update { background: color-mix(in srgb, var(--g-accent) 8%, transparent) !important; border: 1px solid color-mix(in srgb, var(--g-accent) 15%, transparent); }
.id-update:hover { background: color-mix(in srgb, var(--g-accent) 15%, transparent) !important; }
.id-retire { background: color-mix(in srgb, var(--g-error) 8%, transparent) !important; border: 1px solid color-mix(in srgb, var(--g-error) 15%, transparent); }
.id-retire:hover { background: color-mix(in srgb, var(--g-error) 15%, transparent) !important; }

/* Bottom section: description + metrics */
.id-bottom {
  padding: 0 14px 12px;
  position: relative;
  z-index: 1;
}

.id-desc {
  font-size: 12px; color: var(--g-text-1); line-height: 1.5;
}

.id-metrics {
  display: flex; gap: 16px; flex-wrap: wrap; margin-top: 8px;
  padding-top: 8px; border-top: 1px solid var(--g-hairline-1);
}

.id-metric {
  display: flex; align-items: center; gap: 2px;
  font-size: 13px; color: var(--g-text-3);
}

.id-metric strong {
  color: var(--g-text-1); font-weight: 700; font-variant-numeric: tabular-nums; margin-right: 3px;
}
</style>
