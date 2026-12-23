<template>
  <canvas v-if="snowing" ref="canvasRef" class="festive-snow" aria-hidden="true" />
</template>

<script setup lang="ts">
/**
 * Snow falling behind the page, in season (festiveSeason.ts). Drawn at 30 frames a second at most,
 * because the glass cards above blur whatever moves behind them; the browser pauses it in a hidden
 * tab. Nothing is drawn for a user who asked for reduced motion.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import { showFestiveLook } from './festiveSeason';

interface Flake {
  x: number;
  y: number;
  r: number;
  speed: number;
  sway: number;
  swayHz: number;
  phase: number;
  spin: number;
  alpha: number;
  /** The few large ones are drawn as six-armed crystals, the rest as soft dots. */
  crystal: boolean;
}

const FRAME_MS = 1000 / 30;
const PX_PER_FLAKE = 9_000;
const MAX_FLAKES = 150;

const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const snowing = computed(() => !reducedMotion && showFestiveLook());

const canvasRef = ref<HTMLCanvasElement | null>(null);
let flakes: Flake[] = [];
let color = '';
let width = 0;
let height = 0;
let rafId = 0;
let lastTs = 0;
let resizeObserver: ResizeObserver | null = null;

function makeFlake(): Flake {
  const depth = Math.random(); // 0 far away, 1 close: closer flakes are larger, faster, brighter
  const crystal = depth > 0.8;
  return {
    x: Math.random() * width,
    y: Math.random() * height,
    r: crystal ? 4 + Math.random() * 3 : 0.8 + depth * 1.8,
    speed: 14 + depth * 34,
    sway: 6 + Math.random() * 16,
    swayHz: 0.05 + Math.random() * 0.12,
    phase: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 0.8,
    alpha: 0.25 + depth * 0.45,
    crystal,
  };
}

function resize(): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  width = canvas.clientWidth;
  height = canvas.clientHeight;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const count = Math.min(MAX_FLAKES, Math.round((width * height) / PX_PER_FLAKE));
  flakes = Array.from({ length: count }, makeFlake);
}

function drawCrystal(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.beginPath();
  for (let arm = 0; arm < 6; arm++) {
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    ctx.moveTo(-r * 0.28, -r * 0.88);
    ctx.lineTo(0, -r * 0.6);
    ctx.lineTo(r * 0.28, -r * 0.88);
    ctx.rotate(Math.PI / 3);
  }
  ctx.stroke();
}

function draw(ts: number): void {
  rafId = requestAnimationFrame(draw);
  if (ts - lastTs < FRAME_MS - 2) return;
  const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
  lastTs = ts;
  const ctx = canvasRef.value?.getContext('2d');
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const t = ts / 1000;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.lineCap = 'round';
  for (const f of flakes) {
    f.y += f.speed * dt;
    if (f.y > height + f.r) {
      f.y = -f.r;
      f.x = Math.random() * width;
    }
    const x = f.x + Math.sin(t * f.swayHz * Math.PI * 2 + f.phase) * f.sway;
    ctx.globalAlpha = f.alpha;
    if (f.crystal) {
      ctx.save();
      ctx.translate(x, f.y);
      ctx.rotate(f.phase + t * f.spin);
      drawCrystal(ctx, f.r);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function readColor(): void {
  if (canvasRef.value) color = getComputedStyle(canvasRef.value).color;
}
// The theme attribute is on <html> before resolvedTheme's watchers run.
watch(resolvedTheme, readColor, { flush: 'post' });

function stop(): void {
  cancelAnimationFrame(rafId);
  resizeObserver?.disconnect();
  resizeObserver = null;
}

// The canvas comes and goes with the flag, which can change while the page is open.
watch(canvasRef, (canvas) => {
  stop();
  if (!canvas) return;
  readColor();
  resize();
  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  lastTs = 0;
  rafId = requestAnimationFrame(draw);
}, { flush: 'post' });

onBeforeUnmount(stop);
</script>

<style scoped>
.festive-snow {
  position: absolute;
  top: 0;
  left: 50%;
  width: 100vw;
  height: 100vh;
  transform: translateX(-50%);
  pointer-events: none;
  color: var(--g-text-1);
}

/* White flakes vanish on the light canvas: there they take the chain accent. */
:root[data-theme='light'] .festive-snow {
  color: var(--g-accent);
}
</style>
