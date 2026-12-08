<template>
  <!-- Customize a vault's look on this device (the design canvas's "Customize a vault"). Every
       control is always there, enabled or not, so the dialog keeps one size whatever is chosen. -->
  <BaseDialog
    :is-open="isOpen"
    size="lg"
    :min-height="0"
    height="90vh"
    :persistent="saving"
    :title="$t('gerovault.look.title', { name: shownName })"
    @close="close()"
  >
    <template #meta>
      <span class="look-dialog__meta">
        <span class="look-dialog__pill">{{ $t('gerovault.look.localPill') }}</span>
        <span class="t-caption">{{ $t('gerovault.look.localHint') }}</span>
      </span>
    </template>

    <div class="look-dialog" data-test="vault-look-dialog">
      <!-- Live preview: the card as the Vaults screen draws it. -->
      <div
        class="look-dialog__preview"
        :class="{ 'look-dialog__preview--drag': framingBanner }"
        data-test="vault-look-preview"
        @pointerdown="startDrag($event, 'banner')"
        @pointermove="drag($event)"
        @pointerup="endDrag($event)"
        @pointercancel="endDrag($event)"
      >
        <VaultLookBanner :look="previewLook">
          <template v-if="framingBanner && bannerSource" #media>
            <LookCropCanvas :image="bannerSource.bitmap" :crop="bannerRect" :width="PREVIEW_BANNER.width" :height="PREVIEW_BANNER.height" />
          </template>
        </VaultLookBanner>
        <div class="look-dialog__glass glass-liquid">
          <div class="look-dialog__who">
            <VaultLookAvatar class="look-dialog__avatar" :look="previewLook" :name="record.name">
              <template v-if="pictureSource" #media>
                <LookCropCanvas :image="pictureSource.bitmap" :crop="pictureRect" :width="PREVIEW_PICTURE" :height="PREVIEW_PICTURE" />
              </template>
            </VaultLookAvatar>
            <div class="look-dialog__titles">
              <span class="t-body-lg look-dialog__name">{{ shownName }}</span>
              <span class="t-caption">{{ $t('gerovault.look.kindLine', { network: record.network }) }}</span>
            </div>
          </div>
          <p class="t-body-sm look-dialog__preview-text" data-test="vault-look-preview-description">{{ previewDescription }}</p>
        </div>
      </div>

      <div class="look-dialog__columns">
        <!-- Picture -->
        <section class="look-dialog__section" aria-labelledby="vault-look-picture">
          <h3 id="vault-look-picture" class="t-body-lg look-dialog__h">{{ $t('gerovault.look.picture.title') }}</h3>
          <div class="look-dialog__crop">
            <div
              class="look-dialog__cropbox"
              :class="{ 'look-dialog__cropbox--drag': !!pictureSource }"
              role="group"
              :aria-label="$t('gerovault.look.picture.cropLabel')"
              :tabindex="pictureSource ? 0 : -1"
              data-test="vault-look-cropbox"
              @pointerdown="startDrag($event, 'picture')"
              @pointermove="drag($event)"
              @pointerup="endDrag($event)"
              @pointercancel="endDrag($event)"
              @keydown="nudgePicture($event)"
            >
              <LookCropCanvas v-if="pictureSource" :image="pictureSource.bitmap" :crop="pictureRect" :width="CROP_BOX" :height="CROP_BOX" />
              <VaultLookAvatar v-else class="look-dialog__cropbox-avatar" :look="previewLook" :name="record.name" size="lg" />
            </div>
            <div class="look-dialog__crop-controls">
              <label class="look-dialog__slider">
                <span class="t-body-sm look-dialog__strong">{{ $t('gerovault.look.picture.zoom') }}</span>
                <v-slider
                  v-model="zoom"
                  :min="MIN_ZOOM"
                  :max="MAX_ZOOM"
                  :step="0.01"
                  :disabled="!pictureSource || saving"
                  color="var(--g-accent)"
                  track-color="var(--g-hairline-2)"
                  hide-details
                  :aria-label="$t('gerovault.look.picture.zoom')"
                  data-test="vault-look-zoom"
                  @update:model-value="touch()"
                />
              </label>
              <div class="look-dialog__row">
                <GButton tier="secondary" compact :disabled="saving" data-test="vault-look-choose-picture" @click="pictureInput?.click()">
                  {{ $t('gerovault.look.picture.choose') }}
                </GButton>
                <GButton tier="tertiary" compact :disabled="saving || !hasPicture" data-test="vault-look-use-initials" @click="useInitials()">
                  {{ $t('gerovault.look.picture.initials') }}
                </GButton>
              </div>
            </div>
          </div>
          <!-- One slot for the hint and for what went wrong with a file, so nothing below moves. -->
          <p
            class="t-caption look-dialog__hint"
            :class="{ 'look-dialog__hint--error': pictureError }"
            :role="pictureError ? 'alert' : undefined"
            data-test="vault-look-picture-hint"
          >
            {{ pictureError ? $t(`gerovault.look.error.${pictureError}`) : $t('gerovault.look.picture.note') }}
          </p>
          <input ref="pictureInput" type="file" class="look-dialog__file" :accept="ACCEPT" tabindex="-1" aria-hidden="true" data-test="vault-look-picture-file" @change="choose($event, 'picture')" />
        </section>

        <!-- Description -->
        <section class="look-dialog__section">
          <label class="t-body-lg look-dialog__h" for="vault-look-description">{{ $t('gerovault.look.description.title') }}</label>
          <textarea
            id="vault-look-description"
            v-model="description"
            class="look-dialog__text"
            :maxlength="MAX_DESCRIPTION"
            :disabled="saving"
            rows="4"
            data-test="vault-look-description"
            @input="touch()"
          ></textarea>
          <div class="look-dialog__between">
            <span class="t-caption">{{ $t('gerovault.look.description.hint') }}</span>
            <span class="t-caption g-num look-dialog__count" data-test="vault-look-count">{{ $t('gerovault.look.description.count', { count: description.length, max: MAX_DESCRIPTION }) }}</span>
          </div>
        </section>
      </div>

      <!-- Banner -->
      <section class="look-dialog__section" aria-labelledby="vault-look-banner">
        <h3 id="vault-look-banner" class="t-body-lg look-dialog__h">{{ $t('gerovault.look.banner.title') }}</h3>
        <div class="look-dialog__swatches" role="group" :aria-label="$t('gerovault.look.banner.title')">
          <button
            v-for="preset in VAULT_BANNER_PRESETS"
            :key="preset"
            type="button"
            class="look-dialog__swatch"
            :aria-pressed="banner === preset"
            :disabled="saving"
            :data-test="`vault-look-banner-${preset}`"
            @click="pickBanner(preset)"
          >
            <i class="look-dialog__chip" :class="`vault-banner--${preset}`" aria-hidden="true"></i>
            <span>{{ $t(`gerovault.look.banner.${preset}`) }}</span>
          </button>
          <button
            type="button"
            class="look-dialog__swatch"
            :aria-pressed="banner === 'image'"
            :disabled="saving"
            data-test="vault-look-banner-image"
            @click="pickBannerImage()"
          >
            <i class="look-dialog__chip look-dialog__chip--upload" aria-hidden="true"><v-icon size="20">mdi-tray-arrow-up</v-icon></i>
            <span>{{ $t('gerovault.look.banner.image') }}</span>
          </button>
        </div>
        <label class="look-dialog__slider look-dialog__slider--row">
          <span class="t-body-sm look-dialog__strong">{{ $t('gerovault.look.banner.position') }}</span>
          <v-slider
            v-model="bannerY"
            :min="-1"
            :max="1"
            :step="0.01"
            :disabled="!framingBanner || saving"
            color="var(--g-accent)"
            track-color="var(--g-hairline-2)"
            hide-details
            :aria-label="$t('gerovault.look.banner.position')"
            data-test="vault-look-banner-position"
            @update:model-value="touch()"
          />
        </label>
        <p
          class="t-caption look-dialog__hint look-dialog__hint--short"
          :class="{ 'look-dialog__hint--error': bannerError }"
          :role="bannerError ? 'alert' : undefined"
          data-test="vault-look-banner-hint"
        >
          {{ bannerError ? $t(`gerovault.look.error.${bannerError}`) : $t('gerovault.look.banner.note') }}
        </p>
        <input ref="bannerInput" type="file" class="look-dialog__file" :accept="ACCEPT" tabindex="-1" aria-hidden="true" data-test="vault-look-banner-file" @change="choose($event, 'banner')" />
      </section>

      <div class="glass-tier look-dialog__note">
        <v-icon size="18" aria-hidden="true">mdi-information-outline</v-icon>
        <span class="t-caption look-dialog__note-text">{{ $t('gerovault.look.note') }}</span>
      </div>

      <!-- Always one line tall: a failed save says so here without moving the buttons. -->
      <p class="t-caption look-dialog__status" :role="saveError ? 'alert' : undefined" data-test="vault-look-error">{{ saveError ? $t(saveError) : '' }}</p>

      <div class="look-dialog__foot">
        <GButton tier="tertiary" :disabled="saving || isDefault" data-test="vault-look-reset" @click="reset()">{{ $t('gerovault.look.reset') }}</GButton>
        <div class="look-dialog__row">
          <GButton tier="secondary" :disabled="saving" data-test="vault-look-cancel" @click="close()">{{ $t('common.cancel') }}</GButton>
          <GButton tier="primary" :disabled="!dirty || saving" :loading="saving" data-test="vault-look-save" @click="save()">{{ $t('common.save') }}</GButton>
        </div>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The Customize dialog: a vault's picture, banner and description on this device. A chosen file
 * never leaves the page as it came: `lookImage.ts` checks it by its bytes, decodes it, and encodes
 * the framed part again as WebP when Save is pressed; the vault store checks the result once more.
 * Nothing here reaches the manifest, the recovery package, the co-owners or `chrome.storage`.
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { vaultStore as defaultVaultStore } from '@/db/vaultStore';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import LookCropCanvas from './LookCropCanvas.vue';
import VaultLookAvatar from './VaultLookAvatar.vue';
import VaultLookBanner from './VaultLookBanner.vue';
import {
  LookImageError,
  MAX_ZOOM,
  MIN_ZOOM,
  bannerCrop,
  encodeLookImage,
  loadLookSource,
  pictureCrop,
  type LookImageErrorCode,
  type LookSource,
} from './lookImage';
import {
  DEFAULT_BANNER_PRESET,
  LOOK_IMAGE_SPECS,
  MAX_DESCRIPTION,
  VAULT_BANNER_PRESETS,
  bannerImageOf,
  writeDescription,
  type LookImageKind,
  type VaultBannerPreset,
  type VaultLook,
  type VaultLookImage,
} from './lookRules';
import './vaultLook.css';

defineOptions({ name: 'VaultLookDialog' });

const props = defineProps<{
  isOpen: boolean;
  record: VaultRecord;
  walletId: number;
  /** A test passes its own store. */
  store?: VaultStore;
}>();
const emit = defineEmits<{ close: []; saved: [record: VaultRecord] }>();

const ACCEPT = 'image/png,image/jpeg,image/webp';
/** The framing canvases: smaller than what is stored, the same shape. */
const CROP_BOX = 240;
const PREVIEW_PICTURE = 112;
const PREVIEW_BANNER = { width: LOOK_IMAGE_SPECS.banner.width / 2, height: LOOK_IMAGE_SPECS.banner.height / 2 };
/** How far an arrow key moves the picture in the circle. */
const NUDGE = 0.1;

const { t } = useTranslation();
const store = props.store ?? defaultVaultStore;

const shownName = computed(() => (props.record.name ? displayLabel(props.record.name) : t('gerovault.detail.overview.unnamed')));

// The form ------------------------------------------------------------------------------------
const description = ref('');
const banner = ref<VaultBannerPreset | 'image'>(DEFAULT_BANNER_PRESET);
/** The stored images, kept as they are unless replaced or dropped. */
const storedPicture = shallowRef<VaultLookImage | undefined>(undefined);
const storedBanner = shallowRef<VaultLookImage | undefined>(undefined);
/** A newly chosen file, decoded, being framed. */
const pictureSource = shallowRef<LookSource | undefined>(undefined);
const bannerSource = shallowRef<LookSource | undefined>(undefined);
const zoom = ref(MIN_ZOOM);
const pictureX = ref(0);
const pictureY = ref(0);
const bannerY = ref(0);
/** The form is the default look (nothing stored, or reset) and has not been touched since. */
const isDefault = ref(true);
const dirty = ref(false);
const saving = ref(false);
const saveError = ref<string | null>(null);
const pictureError = ref<LookImageErrorCode | null>(null);
const bannerError = ref<LookImageErrorCode | null>(null);
const pictureInput = ref<HTMLInputElement | null>(null);
const bannerInput = ref<HTMLInputElement | null>(null);

function dropSources(): void {
  pictureSource.value?.close();
  bannerSource.value?.close();
  pictureSource.value = undefined;
  bannerSource.value = undefined;
}

function resetFraming(): void {
  zoom.value = MIN_ZOOM;
  pictureX.value = 0;
  pictureY.value = 0;
}

function fill(look: VaultLook | undefined): void {
  dropSources();
  resetFraming();
  bannerY.value = 0;
  description.value = look?.description ?? '';
  storedPicture.value = look?.picture;
  storedBanner.value = bannerImageOf(look);
  const stored = look?.banner;
  banner.value = stored ? ('preset' in stored ? stored.preset : 'image') : DEFAULT_BANNER_PRESET;
  isDefault.value = look === undefined;
  dirty.value = false;
  saveError.value = null;
  pictureError.value = null;
  bannerError.value = null;
}
// Filled each time it opens, so a cancelled edit leaves nothing behind.
watch(() => [props.isOpen, props.record.vaultId] as const, ([open]) => { if (open) fill(props.record.look); }, { immediate: true });
onBeforeUnmount(dropSources);

function touch(): void {
  isDefault.value = false;
  dirty.value = true;
  saveError.value = null;
}

const hasPicture = computed(() => !!pictureSource.value || !!storedPicture.value);
const framingBanner = computed(() => banner.value === 'image' && !!bannerSource.value);

// Framing --------------------------------------------------------------------------------------
const pictureRect = computed(() => pictureCrop(pictureSource.value ?? { width: 1, height: 1 }, { zoom: zoom.value, x: pictureX.value, y: pictureY.value }));
const bannerRect = computed(() => bannerCrop(bannerSource.value ?? { width: 3, height: 1 }, bannerY.value));

const unit = (value: number): number => Math.min(1, Math.max(-1, value));

/** Moves the picture under the circle by a share of the box: the kept square moves the other way. */
function movePicture(dx: number, dy: number): void {
  const source = pictureSource.value;
  if (!source) return;
  const { sw } = pictureRect.value;
  const roomX = source.width - sw;
  const roomY = source.height - sw;
  if (roomX > 0) pictureX.value = unit(pictureX.value - dx * sw * 2 / roomX);
  if (roomY > 0) pictureY.value = unit(pictureY.value - dy * sw * 2 / roomY);
  touch();
}

function moveBanner(dy: number): void {
  const source = bannerSource.value;
  if (!source) return;
  const room = source.height - bannerRect.value.sh;
  if (room > 0) bannerY.value = unit(bannerY.value - dy * bannerRect.value.sh * 2 / room);
  touch();
}

let dragging: { what: LookImageKind; id: number; x: number; y: number; width: number; height: number } | null = null;

function startDrag(event: PointerEvent, what: LookImageKind): void {
  if (saving.value || (what === 'picture' ? !pictureSource.value : !framingBanner.value)) return;
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return;
  dragging = { what, id: event.pointerId, x: event.clientX, y: event.clientY, width: box.width, height: box.height };
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function drag(event: PointerEvent): void {
  if (!dragging || dragging.id !== event.pointerId) return;
  const dx = (event.clientX - dragging.x) / dragging.width;
  const dy = (event.clientY - dragging.y) / dragging.height;
  dragging.x = event.clientX;
  dragging.y = event.clientY;
  if (dragging.what === 'picture') movePicture(dx, dy);
  else moveBanner(dy);
}

function endDrag(event: PointerEvent): void {
  if (dragging?.id === event.pointerId) dragging = null;
}

/** The arrow keys place the picture too, for a keyboard user. */
function nudgePicture(event: KeyboardEvent): void {
  if (!pictureSource.value || saving.value) return;
  const step: Record<string, [number, number]> = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] };
  const move = step[event.key];
  if (!move) return;
  event.preventDefault();
  movePicture(move[0], move[1]);
}

// Choosing -------------------------------------------------------------------------------------
async function choose(event: Event, kind: LookImageKind): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // The same file can be chosen again later.
  input.value = '';
  if (!file) return;
  const error = kind === 'picture' ? pictureError : bannerError;
  error.value = null;
  let source: LookSource;
  try {
    source = await loadLookSource(file);
  } catch (e) {
    error.value = e instanceof LookImageError ? e.code : 'DECODE_FAILED';
    return;
  }
  if (kind === 'picture') {
    pictureSource.value?.close();
    pictureSource.value = source;
    resetFraming();
  } else {
    bannerSource.value?.close();
    bannerSource.value = source;
    bannerY.value = 0;
    banner.value = 'image';
  }
  touch();
}

function useInitials(): void {
  pictureSource.value?.close();
  pictureSource.value = undefined;
  storedPicture.value = undefined;
  pictureError.value = null;
  resetFraming();
  touch();
}

function pickBanner(preset: VaultBannerPreset): void {
  banner.value = preset;
  bannerError.value = null;
  touch();
}

/** "Your image": the one already there, or a file to choose; pressed again, another file. */
function pickBannerImage(): void {
  if (banner.value !== 'image' && (bannerSource.value || storedBanner.value)) {
    banner.value = 'image';
    touch();
    return;
  }
  bannerInput.value?.click();
}

function reset(): void {
  fill(undefined);
  dirty.value = props.record.look !== undefined;
}

// Preview --------------------------------------------------------------------------------------
/** What is typed, as it would be stored; while it cannot be (too long is not possible here), as typed. */
function cleanDescription(): string {
  try {
    return writeDescription(description.value);
  } catch {
    return '';
  }
}

/** The look the form describes, with the stored images it still holds. Newly chosen files are drawn over it. */
const previewLook = computed<VaultLook | undefined>(() => {
  if (isDefault.value) return undefined;
  const text = cleanDescription();
  const image = banner.value === 'image' && !bannerSource.value ? storedBanner.value : undefined;
  return {
    banner: image ? { image } : { preset: banner.value === 'image' ? 'slate' : banner.value },
    ...(storedPicture.value && !pictureSource.value ? { picture: storedPicture.value } : {}),
    ...(text ? { description: text } : {}),
  };
});
const previewDescription = computed(() => {
  const text = cleanDescription();
  return text ? displayLabel(text) : t('gerovault.look.noDescription');
});

// Saving ---------------------------------------------------------------------------------------
async function buildLook(): Promise<VaultLook | null> {
  if (isDefault.value) return null;
  const text = writeDescription(description.value);
  const picture = pictureSource.value
    ? await encodeLookImage(pictureSource.value.bitmap, pictureRect.value, 'picture')
    : storedPicture.value;
  let image: VaultLookImage | undefined;
  if (banner.value === 'image') {
    image = bannerSource.value ? await encodeLookImage(bannerSource.value.bitmap, bannerRect.value, 'banner') : storedBanner.value;
  }
  return {
    // Always said, the default preset too: a saved look is a customized vault.
    banner: image ? { image } : { preset: banner.value === 'image' ? DEFAULT_BANNER_PRESET : banner.value },
    ...(picture ? { picture } : {}),
    ...(text ? { description: text } : {}),
  };
}

async function save(): Promise<void> {
  if (saving.value || !dirty.value) return;
  saving.value = true;
  saveError.value = null;
  try {
    const next = await store.update(props.walletId, props.record.vaultId, { look: await buildLook() });
    emit('saved', next);
    emit('close');
  } catch (e) {
    saveError.value = e instanceof LookImageError ? `gerovault.look.error.${e.code}` : 'gerovault.look.failed';
  } finally {
    saving.value = false;
  }
}

function close(): void {
  if (!saving.value) emit('close');
}
</script>

<style scoped>
.look-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  min-width: 0;
}
.look-dialog__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.look-dialog__pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 var(--g-s-3);
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
  font-size: 12px;
  white-space: nowrap;
}

/* The preview: the card of the Vaults screen, at a fixed height. */
.look-dialog__preview {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  height: 184px;
  padding: var(--g-s-3);
  border-radius: var(--g-r-sheet);
  border: 1px solid var(--g-hairline-2);
  overflow: hidden;
}
.look-dialog__preview--drag {
  cursor: ns-resize;
  touch-action: none;
}
.look-dialog__glass {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3) var(--g-s-4);
  min-width: 0;
}
.look-dialog__who {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  min-width: 0;
}
.look-dialog__avatar {
  margin-top: calc(-1 * var(--g-s-6));
}
.look-dialog__titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.look-dialog__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.look-dialog__preview-text {
  margin: 0;
  line-height: 1.45;
  height: calc(2 * 1.45em);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.look-dialog__columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-5);
}
.look-dialog__section {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  min-width: 0;
}
.look-dialog__h {
  margin: 0;
}
.look-dialog__strong {
  color: var(--g-text-1);
}
.look-dialog__crop {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--g-s-4);
  align-items: center;
}
/* A control, so solid: the picture being framed, with everything outside the circle dimmed. */
.look-dialog__cropbox {
  position: relative;
  width: 120px;
  height: 120px;
  display: grid;
  place-items: center;
  border-radius: var(--g-r-card);
  background: var(--g-raised);
  overflow: hidden;
}
.look-dialog__cropbox--drag {
  cursor: grab;
  touch-action: none;
}
.look-dialog__cropbox :deep(canvas) {
  width: 100%;
  height: 100%;
  display: block;
}
.look-dialog__cropbox--drag::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-iso-edge);
  box-shadow: 0 0 0 999px color-mix(in srgb, var(--g-canvas) 55%, transparent);
  pointer-events: none;
}
.look-dialog__crop-controls {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  min-width: 0;
}
.look-dialog__slider {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.look-dialog__slider--row {
  flex-direction: row;
  align-items: center;
  gap: var(--g-s-3);
}
.look-dialog__slider--row :deep(.v-slider) {
  flex: 1 1 auto;
}
.look-dialog__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.look-dialog__between {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.look-dialog__count {
  flex: none;
}
/* Room for the longest hint, so an error in its place moves nothing. */
.look-dialog__hint {
  margin: 0;
  line-height: 1.45;
  min-height: calc(4 * 1.45em);
}
.look-dialog__hint--short {
  min-height: calc(2 * 1.45em);
}
.look-dialog__hint--error {
  color: var(--g-error);
}
.look-dialog__file {
  display: none;
}
/* A control, so solid. */
.look-dialog__text {
  width: 100%;
  box-sizing: border-box;
  resize: none;
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
  color: var(--g-text-1);
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
}
.look-dialog__text:focus-visible {
  border-color: var(--g-accent);
}

.look-dialog__swatches {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: var(--g-s-2);
}
.look-dialog__swatch {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: 0;
  border: 0;
  background: none;
  color: var(--g-text-2);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.look-dialog__swatch:disabled {
  cursor: default;
}
.look-dialog__swatch[aria-pressed='true'] {
  color: var(--g-text-1);
}
.look-dialog__chip {
  display: grid;
  place-items: center;
  height: 48px;
  border-radius: var(--g-r-control);
  border: 2px solid var(--g-hairline-2);
}
.look-dialog__swatch[aria-pressed='true'] .look-dialog__chip {
  border-color: var(--g-accent);
}
.look-dialog__chip--upload {
  background: var(--g-raised);
  border-style: dashed;
  border-color: var(--g-hairline-3);
  color: var(--g-text-2);
}

.look-dialog__note {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  color: var(--g-text-2);
}
.look-dialog__note-text {
  color: var(--g-text-2);
}
.look-dialog__status {
  margin: 0;
  min-height: 1.5em;
  line-height: 1.5;
  color: var(--g-error);
}
.look-dialog__foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
@media (max-width: 720px) {
  .look-dialog__columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .look-dialog__swatches {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
