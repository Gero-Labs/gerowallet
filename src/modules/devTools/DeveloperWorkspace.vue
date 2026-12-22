<template>
  <main class="developer-tools text-start mx-auto py-4">
    <header class="d-flex align-center justify-space-between flex-wrap ga-3 mb-5">
      <div>
        <h1 class="t-title ma-0">{{ t('dev.title') }}</h1>
        <p class="t-body mt-1 mb-0">{{ t('dev.subtitle') }}</p>
      </div>
      <template v-if="!review">
        <GSegmented class="tool-tabs" :model-value="tool" :options="toolOptions"
          :ariaLabel="t('dev.title')" @update:model-value="choose($event)" />
        <v-select class="tool-switch w-100" :aria-label="t('dev.title')" :model-value="tool" :items="toolOptions"
          item-title="label" item-value="value" :prepend-inner-icon="icons[tool]" variant="outlined"
          density="compact" hide-details attach @update:model-value="choose($event)" />
      </template>
    </header>

    <ImportedReview v-if="review && result?.transaction" :item="result.transaction" :active="review"
      @back="review = false" @clear="reset()" />
    <template v-else>
      <div class="d-flex align-center justify-space-between flex-wrap ga-3 mb-4">
        <div>
          <h2 class="t-heading ma-0">{{ t('dev.' + (tool === 'transaction' ? 'import' : tool + 'Heading')) }}</h2>
          <p class="t-body-sm mt-1 mb-0">{{ t('dev.' + tool + 'Hint') }}</p>
        </div>
        <GButton v-if="!input" compact prepend-icon="mdi-flask-outline" data-test="example" @click="loadExample">
          {{ t('dev.example') }}
        </GButton>
      </div>
      <div v-if="tool === 'utilities'" class="mb-4 tool-conversions">
        <GSegmented class="tool-tabs" size="sm" :model-value="mode" :options="conversionOptions"
          :ariaLabel="t('dev.utilities')" @update:model-value="choose(tool, $event)" />
        <v-select class="tool-switch w-100" :aria-label="t('dev.utilities')" :model-value="mode" :items="conversionOptions"
          item-title="label" item-value="value" variant="outlined" density="compact" hide-details attach
          @update:model-value="choose(tool, $event)" />
      </div>

      <div :key="draftKey()" class="tool-grid">
        <section class="glass-panel d-flex flex-column ga-3 pa-4" :class="{ 'is-over': over }"
          @drop.prevent="drop" @dragover.prevent="over = supportsFile" @dragleave="over = false">
          <div class="d-flex align-center justify-space-between flex-wrap ga-1">
            <div class="d-flex align-center ga-2 flex-wrap">
              <label class="t-body-lg" for="developer-input">{{ inputLabel }}</label>
              <span v-if="result?.cborBytes" class="t-caption g-num">{{ t('dev.bytes', { count: result.cborBytes }) }}</span>
            </div>
            <GButton v-if="input || error" data-test="clear-input" compact tier="tertiary" prepend-icon="mdi-close" @click="reset()">
              {{ t('copilot.feed.clear') }}
            </GButton>
            <GButton v-else compact tier="tertiary" prepend-icon="mdi-clipboard-outline" data-test="paste" @click="paste">
              {{ t(supportsFile ? 'dev.pasteDecode' : 'common.paste') }}
            </GButton>
          </div>
          <v-textarea id="developer-input" ref="field" class="g-mono" variant="outlined" density="compact"
            :model-value="input" :error="!!error" :aria-describedby="error ? 'dev-error' : undefined"
            :placeholder="placeholder" :rows="supportsFile ? 6 : 4" hide-details persistent-placeholder
            aria-keyshortcuts="Control+Enter Meta+Enter"
            autocomplete="off" autocapitalize="off" spellcheck="false" dir="ltr"
            @update:model-value="edit($event ?? '')" @keydown.ctrl.enter.prevent="run" @keydown.meta.enter.prevent="run" />
          <GNote v-if="error" id="dev-error" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ t('dev.' + error) }}</GNote>
          <div v-if="supportsFile" class="glass-tier d-flex align-center justify-center flex-wrap ga-2 pa-3">
            <input ref="picker" type="file" hidden accept=".cbor,.tx,.signed,.json,.txt,.hex,.bin,application/cbor,application/json,text/plain"
              @change="pick" />
            <GButton compact prepend-icon="mdi-file-upload-outline" @click="picker?.click()">
              {{ t('governance.drepVerifyUpload') }}
            </GButton>
            <span class="t-body-sm">{{ t('dev.drop') }}</span>
          </div>
          <CopyButton v-if="result?.transaction" :value="result.transaction.cbor" :title="t('dev.copyTx')" small />
          <div v-else class="d-flex align-center ga-3">
            <GButton class="flex-grow-1" tier="primary" data-test="inspect" :disabled="!hasInput" append-icon="mdi-arrow-right" @click="run">
              {{ t(supportsFile ? 'dev.inspect' : 'dev.convert') }}
            </GButton>
            <kbd class="g-mono text-no-wrap" aria-hidden="true">{{ shortcut }}</kbd>
          </div>
        </section>

        <section ref="resultPanel" class="glass-panel d-flex flex-column ga-3 pa-4">
          <div class="d-flex align-center justify-space-between flex-wrap ga-1 tool-result-header">
            <h3 class="t-body-lg ma-0">{{ t('dev.result') }}</h3>
            <div v-if="result" class="d-flex align-center flex-wrap ga-2">
              <JsonExplorer v-if="format === 'JSON'" :title="t('dev.jsonTitle', { name: t(labels[tool]) })" :text="result.output"
                :parts="outputParts" :filename="result.transaction?.tx.id || (tool === 'utilities' ? 'value' : tool)" />
              <CopyButton :value="result.output" :title="t(format === 'JSON' ? 'dev.copyJson' : 'common.copy')" small />
            </div>
            <span v-else class="t-caption">{{ format }}</span>
          </div>
          <div v-if="!result" class="d-flex flex-column align-center justify-center flex-grow-1 py-5">
            <IsoScene name="empty" class="tool-scene" />
            <p class="t-body-sm mt-2 mb-0">{{ t('dev.empty') }}</p>
          </div>
          <template v-else>
            <dl v-if="result.facts.length" class="glass-tier d-flex flex-wrap ga-3 pa-3 ma-0" role="status">
              <div v-for="[label, value] in result.facts" :key="label" class="flex-grow-1">
                <dt class="t-caption">{{ t(label) }}</dt>
                <dd class="g-num t-body ma-0">{{ value.startsWith('dev.') ? t(value) : value }}</dd>
              </div>
            </dl>
            <div v-if="reference">
              <span class="t-caption">{{ t(result.utxoRef ? 'dev.reference' : 'dashboard.transactionId') }}</span>
              <div class="d-flex align-center justify-space-between ga-2">
                <code class="g-mono tool-id">{{ reference }}</code>
                <CopyButton :value="reference" :label="t(result.utxoRef ? 'dev.copyRef' : 'dev.copyId')" small />
              </div>
            </div>
            <pre tabindex="0" :aria-label="t('dev.result')" dir="ltr" class="tool-code g-mono ma-0"><span v-for="(part, i) in outputParts" :key="i" :class="{ 'tool-json-key': i % 2 }">{{ part }}</span></pre>
            <template v-if="result.transaction">
              <p class="t-caption mt-auto mb-0">{{ t(sample ? 'dev.demo' : 'dev.decoded') }}</p>
              <GButton v-if="!sample" tier="primary" block append-icon="mdi-arrow-right" data-test="review" @click="review = true">
                {{ t('gerovault.spend.build') }}
              </GButton>
            </template>
          </template>
        </section>
      </div>
      <footer class="d-flex align-center justify-space-between flex-wrap ga-2 mt-4">
        <p class="d-flex align-center ga-2 t-caption ma-0"><v-icon size="16">mdi-shield-lock-outline</v-icon>{{ t('dev.privacy') }}</p>
        <GButton v-if="drafts.size" compact tier="tertiary" data-test="clear-all" @click="clearAll">{{ t('dev.clearAll') }}</GButton>
      </footer>
    </template>
  </main>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onScopeDispose, ref, shallowReactive, shallowRef } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { conversions, example, fileText, InputError, inspect, maxChars, tools, type Conversion, type Inspection, type Tool } from './codec';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GSegmented from '@/shared/components/GSegmented/GSegmented.vue';
import GNote from '@/shared/components/GNote.vue';
import IsoScene from '@/shared/components/iso/IsoScene.vue';
import JsonExplorer from './JsonExplorer.vue';
const ImportedReview = defineAsyncComponent(() => import('./ImportedReview.vue'));
const { t } = useTranslation();
const icons = { transaction: 'mdi-file-import-outline', witness: 'mdi-signature-freehand', utxo: 'mdi-cube-outline',
  address: 'mdi-map-marker-outline', utilities: 'mdi-swap-horizontal' };
const labels = { transaction: 'card.transaction', witness: 'dev.witness', utxo: 'common.utxo', address: 'common.address', utilities: 'dev.utilities' };
const toolOptions = computed(() => tools.map(value => ({
  value, label: t(labels[value]), icon: icons[value], dataTest: 'tool-' + value,
})));
const conversionOptions = computed(() => conversions.map(value => ({ value, label: t('dev.' + value) })));
const tool = ref<Tool>('transaction');
const mode = ref<Conversion>('textHex');
const input = ref('');
const error = ref('');
const result = shallowRef<Inspection>();
const resultPanel = ref<HTMLElement>();
const reference = computed(() => result.value?.transaction?.tx.id ?? result.value?.utxoRef);
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘ Enter' : 'Ctrl + Enter';
// One transient draft per tool. DevTools unmounts us on navigation, lock or account change.
// Only cache input and inspection, never auth, signed exports or file handles.
const drafts = shallowReactive(new Map<Tool | Conversion, {
  input: string; result?: Inspection; sample: boolean; error: string;
}>());
const draftKey = () => tool.value === 'utilities' ? mode.value : tool.value;
const over = ref(false);
const review = ref(false);
const sample = ref(false);
const field = ref<{ focus: () => void }>();
const picker = ref<HTMLInputElement>();
const supportsFile = computed(() => tool.value !== 'address' && tool.value !== 'utilities');
const rawText = computed(() => tool.value === 'utilities' && mode.value === 'textHex');
const hasInput = computed(() => !!(rawText.value ? input.value : input.value.trim()));
const inputLabel = computed(() => supportsFile.value ? 'CBOR' : tool.value === 'address' ? 'Bech32 / Hex' :
  rawText.value ? 'UTF-8' : mode.value === 'lovelace' ? t('transactions.lovelace') : 'Hex');
const format = computed(() => supportsFile.value || (tool.value === 'utilities' && mode.value === 'value') ? 'JSON'
  : tool.value === 'address' ? 'Hex / Bech32' : mode.value === 'hexText' ? 'UTF-8' : 'Hex');
const placeholder = computed(() => supportsFile.value ? t('dev.placeholder') : example(tool.value, mode.value));
// Keep pasted values as text nodes, including metadata that looks like HTML.
const outputParts = computed(() => {
  const text = result.value?.output ?? '';
  return format.value === 'JSON' && text.length < 32768
    ? text.split(/^( *"(?:[^"\\]|\\.)*")(?=: )/gm) : [text];
});
let revision = 0;
onScopeDispose(() => { revision++; });

function edit(value: string) {
  revision++;
  input.value = value;
  result.value = undefined;
  sample.value = false;
  error.value = value.length > maxChars ? 'tooLarge' : '';
}
function reset() {
  review.value = false;
  edit('');
  field.value?.focus();
}
function clearAll() {
  drafts.clear();
  reset();
}
function choose(key: Tool, conversion = mode.value) {
  if (key === tool.value && conversion === mode.value) return;
  if (input.value && input.value.length <= maxChars) {
    drafts.set(draftKey(), { input: input.value, result: result.value, sample: sample.value, error: error.value });
  }
  tool.value = key;
  mode.value = conversion;
  const draft = drafts.get(draftKey());
  drafts.delete(draftKey());
  edit(draft?.input ?? '');
  if (draft) {
    result.value = draft.result;
    sample.value = draft.sample;
    error.value = draft.error;
  }
}
function run() {
  if (!hasInput.value) return;
  revision++;
  error.value = '';
  result.value = undefined;
  try {
    result.value = inspect(tool.value, input.value, mode.value);
    // On a narrow screen the result starts below the editor, often out of view.
    void nextTick(() => {
      const panel = resultPanel.value;
      if (result.value && panel && panel.getBoundingClientRect().top > window.innerHeight * 0.7) {
        panel.scrollIntoView({ block: 'start' });
      }
    });
  }
  catch (e) { error.value = e instanceof InputError ? e.message : 'badFile'; }
}
function loadExample() {
  edit(example(tool.value, mode.value));
  sample.value = true;
  run();
}
async function paste() {
  const current = ++revision;
  try {
    const value = await navigator.clipboard.readText();
    if (current !== revision) return;
    edit(value);
    if (supportsFile.value) run();
  } catch {
    if (current === revision) { error.value = 'pasteError'; field.value?.focus(); }
  }
}
function drop(event: DragEvent) {
  over.value = false;
  if (supportsFile.value) void readFile(event.dataTransfer?.files[0]);
}
function pick(event: Event) {
  const element = event.target as HTMLInputElement;
  void readFile(element.files?.[0]);
  element.value = '';
}
async function readFile(file?: File) {
  if (!file) return;
  edit('');
  if (file.size > maxChars) { error.value = 'tooLarge'; return; }
  const current = revision;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (current !== revision) return;
    const content = fileText(bytes);
    if (!content.trim()) { error.value = 'badFile'; return; }
    edit(content);
    run();
  } catch {
    if (current === revision) error.value = 'badFile';
  }
}
</script>

<style scoped>
.developer-tools { container-type: inline-size; max-width: 1120px; }
.tool-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--g-s-4); }
.tool-grid > section { min-width: 0; overflow-wrap: anywhere; }
.tool-result-header { min-height: var(--g-btn-h-compact); }
.tool-scene { max-width: 168px; }
.tool-id { text-wrap: balance; }
.tool-code { white-space: pre-wrap; overflow: auto; max-height: clamp(180px, 26vh, 320px); }
.tool-json-key { color: var(--g-accent); }
.is-over { outline: 2px solid var(--g-accent); }
.tool-switch { display: none; }
@container (max-width: 400px) {
  kbd { display: none; }
}
@container (max-width: 740px) {
  .tool-grid { grid-template-columns: minmax(0, 1fr); }
  .tool-tabs { display: none; }
  .tool-switch { display: flex; }
}
</style>
