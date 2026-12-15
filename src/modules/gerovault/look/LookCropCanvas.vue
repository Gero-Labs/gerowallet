<template>
  <!-- A picture as the user is framing it, before it is encoded: the kept part of the decoded file. -->
  <canvas ref="el" :width="width" :height="height" aria-hidden="true"></canvas>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { drawCrop, type CropRect } from './lookImage';

defineOptions({ name: 'LookCropCanvas' });

const props = defineProps<{ image: CanvasImageSource; crop: CropRect; width: number; height: number }>();
const el = ref<HTMLCanvasElement | null>(null);

function draw(): void {
  const context = el.value?.getContext('2d');
  if (context) drawCrop(context, props.image, props.crop, props.width, props.height);
}

onMounted(draw);
// After the DOM update: changing the canvas's size clears it.
watch(() => [props.image, props.crop, props.width, props.height], draw, { flush: 'post' });
</script>
