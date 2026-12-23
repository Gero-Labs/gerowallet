<template>
  <!-- The two lens filters the `glass-lens` material bends its backdrop through.
       Mounted once per app root (dashboard and side panel). Pure SVG, no image: a blurred
       flood gives a distance-from-edge field, its x and y slopes become the displacement map,
       and the map is smoothed so the bend never folds the pixels it moves (a stronger map tore
       text and edges in review, 2026-12-10). Chromium applies SVG filters to a backdrop;
       elsewhere the material falls back to its plain fill. -->
  <svg class="g-lens-defs" aria-hidden="true" focusable="false" width="0" height="0">
    <defs>
      <filter v-for="lens in LENSES" :id="lens.id" :key="lens.id" x="0" y="0" width="1" height="1">
        <feFlood flood-color="white" result="flood" />
        <feGaussianBlur in="flood" :stdDeviation="lens.edge" edgeMode="none" result="edge" />
        <feColorMatrix in="edge" type="matrix" :values="ALPHA_TO_RG" result="height" />
        <feConvolveMatrix in="height" order="9 1" kernelMatrix="-1 0 0 0 0 0 0 0 1" divisor="1" bias="0.5"
          preserveAlpha="true" edgeMode="duplicate" result="slopeX" />
        <feConvolveMatrix in="height" order="1 9" kernelMatrix="-1 0 0 0 0 0 0 0 1" divisor="1" bias="0.5"
          preserveAlpha="true" edgeMode="duplicate" result="slopeY" />
        <feColorMatrix in="slopeX" type="matrix" :values="KEEP_R" result="mapX" />
        <feColorMatrix in="slopeY" type="matrix" :values="KEEP_G" result="mapY" />
        <feComposite in="mapX" in2="mapY" operator="arithmetic" k2="1" k3="1" result="rough" />
        <feGaussianBlur in="rough" :stdDeviation="lens.smooth" edgeMode="duplicate" result="map" />
        <feDisplacementMap in="SourceGraphic" in2="map" :scale="lens.strength" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  </svg>
</template>

<script setup lang="ts">
// The values the user accepted on the concept canvas (2026-12-10): a mild bend that keeps
// edges whole. `g-lens` for controls, `g-lens-soft` for larger panes.
const LENSES = [
  { id: 'g-lens', edge: 10, strength: 22, smooth: 3 },
  { id: 'g-lens-soft', edge: 14, strength: 18, smooth: 4 },
] as const;
const ALPHA_TO_RG = '0 0 0 1 0  0 0 0 1 0  0 0 0 0 0  0 0 0 0 1';
const KEEP_R = '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0 1';
const KEEP_G = '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1';
</script>

<style scoped>
.g-lens-defs { position: absolute; width: 0; height: 0; overflow: hidden; pointer-events: none; }
</style>
