<template>
  <div class="d-flex flex-wrap flex-grow-1">
    <v-row no-gutters>
      <v-col cols="12" class="pa-2">
        <v-card class="transparent" flat>
    <div class="d-flex flex-wrap flex-grow-1">
      <v-row>
        <v-col cols="12" xl="8" lg="8">
          <v-card flat variant="outlined" class="liquid-glass">
            <v-card-title>{{ $t('swap.swap') }}</v-card-title>
            <v-card-text class="text-center justify-center">
              <GeroSwapEmbed context="page" />
            </v-card-text>
          </v-card>
        </v-col>
        <v-col cols="12" xl="4" lg="4">
          <v-card flat variant="outlined" class="fill-height liquid-glass">
            <v-card-title>{{ $t('swap.pendingOrders') }}</v-card-title>
          </v-card>
        </v-col>
      </v-row>
    </div>
        </v-card>
      </v-col>
    </v-row>
  </div>
</template>
<script setup lang="ts">
import GeroSwapEmbed from '@/modules/swap/components/GeroSwapEmbed.vue';
</script>

<style scoped>
.mt-2 {
  margin-top: 8px;
}

.z-index-5 {
  z-index: 5;
}

.mt-n4 {
  margin-top: -18px;
}

.rounded-10 {
  border-radius: 10px;
}

.centered-input.v-text-field.v-text-field--solo .v-input__control input {
  text-align: center;
  font-size: 14px;
  padding: 0;
}

.theme--dark.centered-input.v-text-field--solo > .v-input__control > .v-input__slot {
  background: transparent;
}

.text-white input {
  color: white !important; /* theme-invariant: SettingsOverlay field on the dark scrim */
}

.text-black input {
  color: black !important; /* theme-invariant: SettingsOverlay field on the selected gradient button */
}

.text-white.opacity {
  opacity: 0.3;
}

@keyframes metronome-example {
  from {
    transform: scale(.5);
  }

  to {
    transform: scale(1);
  }
}

.v-avatar--metronome {
  animation-name: metronome-example;
  animation-iteration-count: infinite;
  animation-direction: alternate;
}
</style>
