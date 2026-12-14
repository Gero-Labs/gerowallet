<template>
  <!-- NFT Gallery Container -->
  <div class="nft-gallery-container adaptive-container" :style="{ minHeight: containerHeight + 'px' }">
    <!-- Dynamic height container to match assets table -->
    <div class="gallery-wrapper">
      <!-- Grid View -->
      <div class="gallery-grid px-3" :class="gridSizeClass" :style="{ '--card-size': cardSize + 'px' }">
        <v-card
          v-for="collection in paginatedCollectibles"
          :key="collection.id || collection.name"
          class="nft-collection-card liquid-glass-card"
          @click="handleOnRowClick(collection)"
        >
          <!-- Image Container -->
          <div class="card-image-container" :style="{ height: cardSize + 'px' }">
            <v-img
              :src="collection.img"
              :alt="collection.name"
              :aspect-ratio="1"
              class="collection-image"
              :gradient="
                collection.isScam
                  ? 'to bottom, transparent 60%, var(--g-error) 100%'
                  : 'to bottom, transparent 60%, var(--nft-shade) 100%'
              "
            >
              <!-- Overlay badges -->
              <div class="card-badges">
                <v-chip size="small" variant="outlined" class="quantity-chip">
                  {{ $t('assets.itemsCount', { count: Number(collection.quantity || 1).toLocaleString('en-US') }, Number(collection.quantity || 1)) }}
                </v-chip>
                <v-chip v-if="collection.isScam" size="small" color="error">
                  <v-icon start size="x-small">mdi-alert-decagram</v-icon>
                  {{ $t('assets.scam') }}
                </v-chip>
                <!-- Listed on Gero's market: the price of the one NFT, or how many of the collection. -->
                <v-chip v-if="listedBadgeText(collection)" size="small" variant="outlined" class="listed-chip" data-testid="collection-listed-badge">
                  {{ listedBadgeText(collection) }}
                </v-chip>
              </div>
            </v-img>
          </div>

          <!-- Card Content with Liquid Glass Effect -->
          <div class="card-content-overlay">
            <h3 class="collection-name-glass">{{ collection.name }}</h3>
          </div>
        </v-card>
      </div>

      <!-- Pagination for gallery views -->
      <div v-if="totalPages > 1" class="text-center mb-2">
        <v-pagination
          v-model="collectiblesPage"
          :length="totalPages"
          :total-visible="5"
          circle
          class="compact-pagination"
        ></v-pagination>
      </div>
    </div>
    <TokensDialog @close="closeDialog" :modalData="dialogData" />
  </div>
</template>

<script setup lang="ts">
import '@/shared/styles/compact-pagination.css';
import { useNativeCurrency } from '@/modules/market/composables/useNativeCurrency';
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import TokensDialog from '@/modules/assets/dialogs/TokensDialog.vue';
import { useCollectibleCollections } from '@/shared/composables/useCollectibleCollections';
import { useMyListings } from '@/shared/composables/useMyListings';
import { useTranslation } from '@/shared/composables/useTranslation';
import { formatLovelaceAsAda } from '@/shared/utils/format';
import { nftMarketListingsVisible } from '@/shared/utils/nftMarketAvailability';

// Props
interface Props {
  hideScam?: boolean;
  searchTerm?: string;
  sortBy?: string;
  containerHeight?: number;
}

const props = withDefaults(defineProps<Props>(), {
  hideScam: false,
  searchTerm: '',
  sortBy: 'name',
  containerHeight: 348,
});

// Emits
defineEmits(['rowClick']);

const { t, tc } = useTranslation();
const { currencyTicker: ticker } = useNativeCurrency();

// The wallet's collections, with the NFTs it has listed added back where Gero's market is
// available: a listed NFT is locked at the market contract and so absent from the store's own.
const collections = useCollectibleCollections();
const { byUnit } = useMyListings();

/**
 * Shape of a walletStore collection as this tab consumes it. The store keeps
 * the bag untyped ({}), so the contract is pinned here at the consumer.
 */
interface CollectionEntry {
  id?: string;
  name: string;
  img?: string;
  description?: string | string[];
  quantity?: number;
  isScam?: boolean;
  items: NonNullable<InstanceType<typeof TokensDialog>['$props']['modalData']>['items'];
}

// Advanced Gallery Features
const collectiblesPage = ref<number>(1);
const dialogData = ref<CollectionEntry | null>(null);
const screenWidth = ref<number>(window.innerWidth);

// Pagination settings
const itemsPerPage = 14; // 2 rows of 7 items

// Methods
const handleOnRowClick = (collection: CollectionEntry) => {
  dialogData.value = collection;
};

const closeDialog = () => {
  dialogData.value = null;
};

/**
 * What the "Listed" badge of a collection card says, or '' for none: the price when the
 * collection is that one NFT, otherwise how many of its NFTs are listed.
 */
function listedBadgeText(collection: CollectionEntry): string {
  if (!nftMarketListingsVisible()) return '';
  const listed = collection.items.map((item) => byUnit.value.get(String(item.unit).toLowerCase())).filter((listing) => listing !== undefined);
  if (listed.length === 0) return '';
  if (listed.length === 1 && collection.items.length === 1) {
    return t('nftMarket.badge.listed', { ticker: ticker.value, price: formatLovelaceAsAda(listed[0]!.datum.price) });
  }
  return tc('nftMarket.badge.listedCount', listed.length, { count: listed.length });
}

// Computed properties
const collectibles = computed<CollectionEntry[]>(() => {
  let res = Object.values(collections.value as unknown as Record<string, CollectionEntry>).filter((collection) =>
    collection.items.every(item => !item.metadata)
  );
  if (res && props.hideScam) {
    res = res.filter((collection) => !collection.isScam);
  }
  return res;
});

// const sortOptionsDropdown = computed(() => [
//   { text: 'Name (A-Z)', value: 'name' },
//   { text: 'Name (Z-A)', value: 'name_desc' },
//   { text: 'Quantity (High-Low)', value: 'quantity_desc' },
//   { text: 'Quantity (Low-High)', value: 'quantity' },
// ]);

const cardSize = computed(() => {
  // Dynamically size cards based on available height
  const baseSize = props.containerHeight <= 200 ? 80 : 110;

  if (screenWidth.value <= 480) {
    return baseSize - 10;
  } else if (screenWidth.value <= 768) {
    return baseSize;
  } else if (screenWidth.value <= 1200) {
    return baseSize + 10;
  } else {
    return baseSize + 20;
  }
});

const gridSizeClass = computed(() => {
  return 'grid-7-cols'; // 7 columns for large screens
});

const dynamicItemsPerPage = computed(() => itemsPerPage);

// Use the shared container height from the parent
const containerHeight = computed(() => props.containerHeight);

const sortedCollectibles = computed(() => {
  if (!collectibles.value) return [];

  let sorted: CollectionEntry[] = [...collectibles.value];

  // Apply search filter using prop instead of local ref
  if (props.searchTerm && props.searchTerm.trim()) {
    const searchTerm = props.searchTerm.toLowerCase().trim();
    sorted = sorted.filter((collection) => {
      // Search in name
      if (collection.name && collection.name.toLowerCase().includes(searchTerm)) {
        return true;
      }

      // Search in description
      if (collection.description) {
        let descriptionText = '';
        if (typeof collection.description === 'string') {
          descriptionText = collection.description;
        } else if (Array.isArray(collection.description)) {
          descriptionText = collection.description.join(' ');
        }
        if (descriptionText.toLowerCase().includes(searchTerm)) {
          return true;
        }
      }

      return false;
    });
  }

  // Then apply sorting
  switch (props.sortBy) {
    case 'name_desc':
      sorted.sort((a, b) => b.name.localeCompare(a.name));
      break;
    case 'quantity':
      sorted.sort((a, b) => (a.quantity || 0) - (b.quantity || 0));
      break;
    case 'quantity_desc':
      sorted.sort((a, b) => (b.quantity || 0) - (a.quantity || 0));
      break;
    default: // 'name'
      sorted.sort((a, b) => a.name.localeCompare(b.name));
  }

  return sorted;
});

const paginatedCollectibles = computed(() => {
  const start = (collectiblesPage.value - 1) * dynamicItemsPerPage.value;
  const end = start + dynamicItemsPerPage.value;
  return sortedCollectibles.value.slice(start, end);
});

const totalPages = computed(() => {
  return Math.ceil(sortedCollectibles.value.length / dynamicItemsPerPage.value);
});

// Watch for search changes to reset pagination
watch(
  () => props.searchTerm,
  () => {
    collectiblesPage.value = 1;
  }
);

// Resize handler
const handleResize = () => {
  screenWidth.value = window.innerWidth;
  collectiblesPage.value = 1; // Reset to page 1 when screen size changes
};

// Lifecycle hooks
onMounted(() => {
  window.addEventListener('resize', handleResize);
});

onUnmounted(() => {
  window.removeEventListener('resize', handleResize);
});
</script>

<style scoped>
/* NFT Gallery Liquid Glass Effects */
.nft-gallery-container {
  position: relative;
  z-index: 1;
  transition: min-height var(--g-dur-slow) ease, height var(--g-dur-slow) ease;
}

.nft-gallery-container.adaptive-container {
  min-height: 148px;
  height: auto;
  overflow: visible;
  display: flex;
  flex-direction: column;
}

.gallery-wrapper {
  transition: height var(--g-dur-slow) ease;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.liquid-glass-card,
.v-card.liquid-glass-card {
  background-color: var(--g-tint-05) !important;
  background-image: none !important;
  backdrop-filter: blur(10px) !important;
  -webkit-backdrop-filter: blur(10px) !important;
  border: 1px solid var(--g-tint-10) !important;
  border-radius: 12px !important;
  transition: background-color var(--g-dur-slow) ease, border-color var(--g-dur-slow) ease, transform var(--g-dur-slow) ease, box-shadow var(--g-dur-slow) ease !important;
  cursor: pointer !important;
  overflow: hidden !important;
}

.liquid-glass-card:hover,
.v-card.liquid-glass-card:hover {
  background-color: var(--g-tint-08) !important;
  backdrop-filter: blur(15px) !important;
  -webkit-backdrop-filter: blur(15px) !important;
  border: 1px solid var(--g-tint-20) !important;
  transform: translateY(-2px) !important;
  box-shadow: var(--g-shadow-lift) !important;
}

.nft-collection-card {
  /* Shade over the collection artwork, under the name and badges, dark in
     both themes, so that text stays --g-on-media. */
  --nft-shade: rgba(0, 0, 0, 0.8); /* theme-invariant: shade over artwork */
  position: relative;
  height: 100%;
  border-radius: var(--g-r-card);
  overflow: hidden;
}

.card-image-container {
  position: relative;
  overflow: hidden;
  border-radius: var(--g-r-card) var(--g-r-card) 0 0;
  transition: transform var(--g-dur-slow) ease;
}

.liquid-glass-card:hover .card-content-overlay {
  height: 55px;
}

.collection-image {
  transition: transform var(--g-dur-slow) ease;
}

.nft-collection-card:hover .collection-image {
  transform: scale(1.05);
}

.card-badges {
  position: relative;
  padding-top: 8px;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1);
  justify-content: space-between;
  padding-left: 8px;
  padding-right: 8px;
}

.quantity-chip {
  background: rgba(0, 0, 0, 0.7) !important; /* theme-invariant: chip over artwork */
  border: 1px solid var(--g-hairline-3) !important;
  color: var(--g-on-media) !important;
}

/* A chip is a control: a solid token reads on any collection picture. */
.listed-chip {
  background: var(--g-raised);
  border-color: var(--g-hairline-2);
  color: var(--g-text-1);
}

.card-content-overlay {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  background: linear-gradient(transparent, var(--nft-shade));
  padding: 8px;
  border-top: 1px solid var(--g-hairline-2);
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  transition: height var(--g-dur-slow) ease;
}

.collection-name-glass {
  color: var(--g-on-media);
  font-size: 12px;
  font-weight: 600;
  margin: 0;
  text-shadow: 0 2px 4px rgba(0, 0, 0, 0.5); /* theme-invariant: text over artwork */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
  transition: white-space var(--g-dur-slow) ease;
}

.liquid-glass-card:hover .collection-name-glass {
  white-space: normal;
  word-wrap: break-word;
  overflow-wrap: break-word;
}

/* Gallery Grid Layouts */
.gallery-grid {
  display: grid;
  gap: 10px;
  transition: color var(--g-dur-slow) ease, background-color var(--g-dur-slow) ease, border-color var(--g-dur-slow) ease, opacity var(--g-dur-slow) ease, transform var(--g-dur-slow) ease, box-shadow var(--g-dur-slow) ease;
  align-content: center; /* Center cards vertically in available space */
  padding-top: 8px;
  padding-bottom: 8px;
  height: 100%;
  box-sizing: border-box;
}

.grid-4-cols {
  grid-template-columns: repeat(4, 1fr);
}

.grid-5-cols {
  grid-template-columns: repeat(5, 1fr);
}

.grid-6-cols {
  grid-template-columns: repeat(6, 1fr);
}

.grid-small {
  grid-template-columns: repeat(auto-fill, minmax(var(--card-size, 126px), 1fr));
}

.grid-medium {
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
}

.grid-large {
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
}

/* Masonry Layout */
.gallery-masonry {
  column-count: 4;
  column-gap: 16px;
}

.masonry-item {
  break-inside: avoid;
  margin-bottom: 16px;
}

@media (max-width: 1200px) {
  .gallery-masonry {
    column-count: 3;
  }
}

@media (max-width: 768px) {
  .gallery-masonry {
    column-count: 2;
  }
  .gallery-grid {
    gap: 12px; /* Smaller gap on mobile */
  }
}

@media (max-width: 480px) {
  .gallery-masonry {
    column-count: 1;
  }
  .gallery-grid {
    gap: 8px; /* Even smaller gap on very small screens */
  }
}

/* List View */
.gallery-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: transparent;
}

.nft-collection-item {
  border-radius: var(--g-r-card);
  margin-left: 8px;
  margin-right: 8px;
}

/* Gallery Controls */
/* Reduce z-index of collectible cards when select is open */
.nft-collection-card {
  position: relative;
  z-index: 1;
}

/* .compact-pagination is the shared recipe in
   src/shared/styles/compact-pagination.css (imported in the script block). */
</style>

<style>
.grid-7-cols {
  grid-template-columns: repeat(7, 1fr);
}
</style>
