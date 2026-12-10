<template>
  <div class="fill-height">
    <vue-highcharts v-if="chartOptions"
                    :options="chartOptions"
                    :highcharts="Highcharts"
    ></vue-highcharts>
    <v-card v-else flat class="transparent fill-height">
      <v-card-title class="justify-center fill-height">
        <template v-if="loading">
          <v-progress-circular indeterminate color="primary" size="24"></v-progress-circular>
          &nbsp;Loading Assets...
        </template>
        <template v-else>
          <v-icon>mdi-alert</v-icon>&nbsp;No Data Available
        </template>
      </v-card-title>
    </v-card>
  </div>
</template>
<script setup lang="ts">
import { toRefs, computed } from 'vue'
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import VueHighcharts from '@/shared/components/VueHighcharts.vue'
import Highcharts from 'highcharts'
import Highcharts3D from 'highcharts/highcharts-3d'
import { walletStore } from '@/stores/walletStore';
import { loadingState } from '@/stores/loading';

Highcharts3D(Highcharts)

const { tokens, collections } = toRefs(walletStore)
const { loading } = toRefs(loadingState)

const collectiblesAmount = computed(() => {
  let amount = 0;
  if (collections.value) {
    Object.values(collections.value).forEach((collection: { items?: unknown[] }) => {
      if (collection.items) {
        amount += collection.items.length
      }
    })
  }
  return amount
})

const chartData = computed<Array<[string, number]>>(() => {
  // Only compute when tokens or collections actually exist and have data
  if (!tokens.value || !collections.value) {
    return []
  }

  const tokenCount = Object.keys(tokens.value).length
  const collectibleCount = collectiblesAmount.value
  const totalTokens = tokenCount + collectibleCount

  if (totalTokens === 0) {
    return []
  }

  return [
    ["Assets", (tokenCount / totalTokens) * 100],
    ["Collectibles", (collectibleCount / totalTokens) * 100],
  ]
});

const filteredChartData = computed(() => {
  return chartData.value.filter(d => d[1] > 0)
})

const isAllZeroes = computed(() => {
  return chartData.value.length === 0 || chartData.value.every(data => data[1] === 0)
})

const computedColors = computed(() => {
  const colors = []
  filteredChartData.value.forEach(data => {
    if (data[0] === 'Assets') {
      colors.push('#00c7f3')
    } else if (data[0] === 'Collectibles') {
      colors.push('#155B75')
    }
  })
  return colors
})

// Highcharts needs concrete colors: read the tokens on the page (--g-text-0
// for labels, --g-text-label for the title and hover, --g-surface behind the
// tooltip; the white, light grey and surface they carried in dark). Reading resolvedTheme re-runs
// the options when the theme flips.
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
const neutrals = computed(() => {
  void resolvedTheme.value;
  return {
    text: token('--g-text-0'),
    label: token('--g-text-label'),
    tipFill: token('--g-surface'),
    tipLine: token('--g-tip-line'),
  };
});

const chartOptions = computed((): Highcharts.Options | null => {
  // Don't render chart while wallet is loading to prevent flickering
  if (loading.value) {
    return null
  }
  
  // Also wait for tokens and collections to be actually loaded
  if (!tokens.value || !collections.value) {
    return null
  }

  if (isAllZeroes.value || filteredChartData.value.length === 0) {
    return null
  }

  const { text, label, tipFill, tipLine } = neutrals.value

  return {
    legend: {
      itemStyle: {
        color: text
      },
      itemHoverStyle: {
        color: label
      },
      labelFormatter(this: { name: string }) {
        return `<b>${this.name}</b>`
      }
    },
    accessibility: {
      enabled: false,
    },
    chart: {
      backgroundColor: 'transparent',
      type: 'pie',
      options3d: {
        enabled: true,
        alpha: 45,
      },
      plotBackgroundColor: null,
      plotBorderWidth: null,
      plotShadow: false,
      height: 250,
      style: {
        fontFamily: 'Inter Variable, Inter, sans-serif',
      },
    },
    credits: {
      enabled: false,
    },
    title: {
      text: '',
      style: {
        color: label,
      },
    },
    tooltip: {
      backgroundColor: tipFill,
      borderColor: tipLine,
      style: {
        fontFamily: 'Inter Variable, Inter, sans-serif',
        color: text,
      },
      pointFormat: '<b>{point.percentage:.1f}%</b>'
    },
    exporting: {
      enabled: false,
      chartOptions: {
        plotOptions: {
          series: {
            dataLabels: {
              enabled: true,
            },
          },
        },
      },
    },
    plotOptions: {
      pie: {
        innerSize: 65,
        depth: 45,
        allowPointSelect: true,
        cursor: 'pointer',
        dataLabels: {
          enabled: true,
          format: '<b>{point.name}</b>: {point.percentage:.1f} %',
        },
        showInLegend: true,
      },
    },
    colors: computedColors.value,
    series: [
      {
        type: 'pie',
        data: filteredChartData.value,
        dataLabels: {
          color: text,
          style: {
            strokeWidth: 0,
          },
        },
      },
    ],
    time: { useUTC: true },
  }
})
</script>
