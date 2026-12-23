import {
  computeDailySeries,
  computeMonthlySeries,
  computeWeekdaySeries,
  computeTypeSeries,
  computeCumulativeSeries
} from './analytics.js';

const dashboardInstances = new Map();

const PALETTE = [
  '#d97706', // Ámbar
  '#5eb07a', // Verde salvia
  '#78716c', // Piedra
  '#b45309', // Cobre
  '#a16207', // Ocre
  '#57534e', // Grafito cálido
  '#dc6868'  // Terracota suave
];

function getThemeColors(theme = 'light') {
  const isLight = theme === 'light';
  return {
    text: isLight ? '#18181b' : '#f3f2ee',
    muted: isLight ? '#66635b' : '#9e9b93',
    grid: isLight ? 'rgba(24, 24, 27, 0.08)' : 'rgba(243, 242, 238, 0.09)',
    tooltipBg: isLight ? '#ffffff' : '#1d1d1b',
    tooltipBorder: isLight ? '#e2dfd7' : '#2e2e2a',
    surface: isLight ? '#ffffff' : '#1d1d1b',
    accent: isLight ? '#b45309' : '#d97706',
    accentFill: isLight ? 'rgba(180, 83, 9, 0.82)' : 'rgba(217, 119, 6, 0.82)',
    green: isLight ? '#2e6f40' : '#5eb07a',
    greenFill: isLight ? 'rgba(46, 111, 64, 0.14)' : 'rgba(94, 176, 122, 0.16)'
  };
}

function destroyChart(id) {
  if (dashboardInstances.has(id)) {
    dashboardInstances.get(id).destroy();
    dashboardInstances.delete(id);
  }
}

function getChartLib() {
  if (typeof window === 'undefined' || typeof window.Chart === 'undefined') {
    return null;
  }
  return window.Chart;
}

/**
 * Renderiza o actualiza la gráfica principal (diaria o mensual según periodo)
 * y únicamente la gráfica secundaria activa para evitar lienzos ocultos 0x0.
 */
export function updateDashboardCharts(logs, theme = 'light', currency = '€', options = {}) {
  const Chart = getChartLib();
  if (!Chart) return;

  const period = options.period || 'month';
  const activeSecondary = options.activeSecondary || 'weekday';
  const colors = getThemeColors(theme);
  const commonTooltip = {
    backgroundColor: colors.tooltipBg,
    titleColor: colors.text,
    bodyColor: colors.text,
    borderColor: colors.tooltipBorder,
    borderWidth: 1,
    padding: 10,
    cornerRadius: 10
  };

  // 1. Gráfica Principal Adaptativa (Diaria en semana/mes, Mensual en 3m/año/todo)
  const monthlyCanvas = document.getElementById('chart-monthly');
  if (monthlyCanvas) {
    destroyChart('chart-monthly');
    const isDaily = period === 'week' || period === 'month';
    const series = isDaily ? computeDailySeries(logs, period) : computeMonthlySeries(logs);
    const hasEarnings = series.earnings.some((v) => v > 0);

    const datasets = [
      {
        type: 'bar',
        label: 'Horas',
        data: series.hours,
        backgroundColor: colors.accentFill,
        borderColor: colors.accent,
        borderWidth: 1,
        borderRadius: 5,
        yAxisID: 'y'
      }
    ];

    if (hasEarnings) {
      datasets.push({
        type: 'line',
        label: `Importe (${currency})`,
        data: series.earnings,
        borderColor: colors.green,
        backgroundColor: colors.greenFill,
        borderWidth: 2.2,
        pointRadius: 3.5,
        pointBackgroundColor: colors.green,
        tension: 0.25,
        yAxisID: 'y1'
      });
    }

    const scales = {
      x: {
        ticks: { color: colors.muted, font: { size: 11 } },
        grid: { display: false }
      },
      y: {
        position: 'left',
        beginAtZero: true,
        title: { display: true, text: 'Horas', color: colors.muted, font: { size: 11 } },
        ticks: { color: colors.muted, font: { size: 11 } },
        grid: { color: colors.grid }
      }
    };

    if (hasEarnings) {
      scales.y1 = {
        position: 'right',
        beginAtZero: true,
        title: { display: true, text: currency, color: colors.green, font: { size: 11 } },
        ticks: { color: colors.green, font: { size: 11 } },
        grid: { drawOnChartArea: false }
      };
    }

    dashboardInstances.set(
      'chart-monthly',
      new Chart(monthlyCanvas, {
        type: 'bar',
        data: { labels: series.labels, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { labels: { color: colors.text, boxWidth: 12 } },
            tooltip: commonTooltip
          },
          scales
        }
      })
    );
  }

  // 2. Patrón por Día de la Semana (solo si es la pestaña secundaria activa)
  const weekdayCanvas = document.getElementById('chart-weekday');
  if (weekdayCanvas && activeSecondary === 'weekday') {
    destroyChart('chart-weekday');
    const weekday = computeWeekdaySeries(logs);

    dashboardInstances.set(
      'chart-weekday',
      new Chart(weekdayCanvas, {
        type: 'bar',
        data: {
          labels: weekday.labels.map((d) => d.slice(0, 3)),
          datasets: [
            {
              label: 'Horas',
              data: weekday.hours,
              backgroundColor: [
                colors.accentFill,
                colors.accentFill,
                colors.accentFill,
                colors.accentFill,
                colors.accentFill,
                'rgba(120, 113, 108, 0.75)',
                'rgba(120, 113, 108, 0.75)'
              ],
              borderRadius: 5
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              ...commonTooltip,
              callbacks: {
                title: (items) => weekday.labels[items[0].dataIndex],
                afterLabel: (ctx) => {
                  const idx = ctx.dataIndex;
                  const earned = weekday.earnings[idx];
                  const sessions = weekday.counts[idx];
                  const lines = [`Sesiones: ${sessions}`];
                  if (earned > 0) lines.push(`Importe: ${earned.toFixed(2)} ${currency}`);
                  return lines;
                }
              }
            }
          },
          scales: {
            x: { ticks: { color: colors.muted }, grid: { display: false } },
            y: { beginAtZero: true, ticks: { color: colors.muted }, grid: { color: colors.grid } }
          }
        }
      })
    );
  }

  // 3. Desglose por Tipo de Hora (Doughnut)
  const typeCanvas = document.getElementById('chart-type');
  if (typeCanvas && activeSecondary === 'type') {
    destroyChart('chart-type');
    const byType = computeTypeSeries(logs);
    const nonZeroIndexes = byType.hours
      .map((h, i) => (h > 0 ? i : -1))
      .filter((i) => i !== -1);

    const labels = nonZeroIndexes.length
      ? nonZeroIndexes.map((i) => byType.labels[i])
      : ['Sin datos'];
    const data = nonZeroIndexes.length
      ? nonZeroIndexes.map((i) => byType.hours[i])
      : [1];
    const bgColors = nonZeroIndexes.length
      ? nonZeroIndexes.map((i) => PALETTE[i % PALETTE.length])
      : ['rgba(148, 163, 184, 0.25)'];

    dashboardInstances.set(
      'chart-type',
      new Chart(typeCanvas, {
        type: 'doughnut',
        data: {
          labels,
          datasets: [
            {
              data,
              backgroundColor: bgColors,
              borderColor: colors.surface,
              borderWidth: 2
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '62%',
          plugins: {
            legend: {
              position: 'bottom',
              labels: { color: colors.text, boxWidth: 12, padding: 12 }
            },
            tooltip: {
              ...commonTooltip,
              enabled: nonZeroIndexes.length > 0,
              callbacks: {
                label: (ctx) => {
                  const origIdx = nonZeroIndexes[ctx.dataIndex];
                  const h = byType.hours[origIdx];
                  const eur = byType.earnings[origIdx];
                  return eur > 0
                    ? ` ${h} h (${eur.toFixed(2)} ${currency})`
                    : ` ${h} h`;
                }
              }
            }
          }
        }
      })
    );
  }

  // 4. Curva Acumulada
  const cumCanvas = document.getElementById('chart-cumulative');
  if (cumCanvas && activeSecondary === 'cumulative') {
    destroyChart('chart-cumulative');
    const cumulative = computeCumulativeSeries(logs);
    const hasEarnings = cumulative.cumulativeEarnings.some((v) => v > 0);

    const datasets = [
      {
        label: 'Horas acumuladas',
        data: cumulative.cumulativeHours,
        borderColor: colors.accent,
        backgroundColor: theme === 'light' ? 'rgba(180, 83, 9, 0.12)' : 'rgba(217, 119, 6, 0.14)',
        fill: true,
        tension: 0.25,
        pointRadius: cumulative.labels.length > 25 ? 1.5 : 3,
        yAxisID: 'y'
      }
    ];

    const scales = {
      x: {
        ticks: { color: colors.muted, maxTicksLimit: 8, font: { size: 11 } },
        grid: { display: false }
      },
      y: {
        position: 'left',
        beginAtZero: true,
        ticks: { color: colors.muted, font: { size: 11 } },
        grid: { color: colors.grid }
      }
    };

    if (hasEarnings) {
      datasets.push({
        label: `Acumulado (${currency})`,
        data: cumulative.cumulativeEarnings,
        borderColor: colors.green,
        backgroundColor: colors.greenFill,
        fill: false,
        tension: 0.25,
        pointRadius: cumulative.labels.length > 25 ? 1.5 : 3,
        yAxisID: 'y1'
      });
      scales.y1 = {
        position: 'right',
        beginAtZero: true,
        ticks: { color: colors.green, font: { size: 11 } },
        grid: { drawOnChartArea: false }
      };
    }

    dashboardInstances.set(
      'chart-cumulative',
      new Chart(cumCanvas, {
        type: 'line',
        data: { labels: cumulative.labels, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { labels: { color: colors.text, boxWidth: 12 } },
            tooltip: commonTooltip
          },
          scales
        }
      })
    );
  }
}

/**
 * Renderiza de forma segura una gráfica generada dinámicamente por Gemini en el chat IA.
 */
export function renderChatChart(canvas, chartConfig, theme = 'dark') {
  const Chart = getChartLib();
  if (!Chart || !canvas || !chartConfig) return null;

  const colors = getThemeColors(theme);
  const allowedTypes = ['bar', 'line', 'doughnut', 'pie'];
  const chartType = allowedTypes.includes(chartConfig.type) ? chartConfig.type : 'bar';
  const isCircular = chartType === 'doughnut' || chartType === 'pie';

  const labels = Array.isArray(chartConfig.labels) ? chartConfig.labels.map(String) : [];
  const rawDatasets = Array.isArray(chartConfig.datasets) ? chartConfig.datasets : [];

  const datasets = rawDatasets.map((ds, idx) => {
    const color = PALETTE[idx % PALETTE.length];
    const data = Array.isArray(ds.data) ? ds.data.map((n) => Number(n) || 0) : [];

    if (isCircular) {
      return {
        label: ds.label || 'Valor',
        data,
        backgroundColor: data.map((_, i) => PALETTE[i % PALETTE.length]),
        borderColor: colors.surface,
        borderWidth: 2
      };
    }

    return {
      label: ds.label || `Serie ${idx + 1}`,
      data,
      backgroundColor: chartType === 'line'
        ? (theme === 'light' ? 'rgba(180, 83, 9, 0.12)' : 'rgba(217, 119, 6, 0.14)')
        : `${color}cc`,
      borderColor: color,
      borderWidth: 2,
      borderRadius: chartType === 'bar' ? 5 : 0,
      fill: chartType === 'line' && rawDatasets.length === 1,
      tension: 0.25
    };
  });

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      title: {
        display: Boolean(chartConfig.title),
        text: chartConfig.title || '',
        color: colors.text,
        font: { size: 13, weight: '600' },
        padding: { bottom: 10 }
      },
      legend: {
        display: isCircular || datasets.length > 1,
        position: isCircular ? 'bottom' : 'top',
        labels: { color: colors.text, boxWidth: 12 }
      },
      tooltip: {
        backgroundColor: colors.tooltipBg,
        titleColor: colors.text,
        bodyColor: colors.text,
        borderColor: colors.tooltipBorder,
        borderWidth: 1
      }
    }
  };

  if (!isCircular) {
    options.scales = {
      x: { ticks: { color: colors.muted, font: { size: 11 } }, grid: { display: false } },
      y: { beginAtZero: true, ticks: { color: colors.muted, font: { size: 11 } }, grid: { color: colors.grid } }
    };
  }

  return new Chart(canvas, {
    type: chartType,
    data: { labels, datasets },
    options
  });
}

/**
 * Comprueba si el navegador soporta compartir archivos de imagen vía Web Share API (ej. Android).
 */
export function canShareImageFiles() {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  if (typeof File === 'undefined') return false;
  try {
    const probeFile = new File([new Uint8Array([0])], 'probe.png', { type: 'image/png' });
    return navigator.canShare({ files: [probeFile] });
  } catch {
    return false;
  }
}

/**
 * Genera un Blob PNG nítido con fondo sólido del tema actual y cabecera opcional.
 */
export async function renderChartExportBlob(canvas, { title = '', subtitle = '', theme = 'dark' } = {}) {
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    throw new Error('La gráfica todavía no está lista para exportar.');
  }

  const colors = getThemeColors(theme);
  const rawScale = canvas.clientWidth ? canvas.width / canvas.clientWidth : 1;
  const scale = Math.max(1, Math.min(3, rawScale));

  const pad = Math.round(20 * scale);
  const headerH = title ? Math.round((subtitle ? 48 : 30) * scale) : 0;

  const out = document.createElement('canvas');
  out.width = canvas.width + pad * 2;
  out.height = canvas.height + pad * 2 + headerH;

  const ctx = out.getContext('2d');
  ctx.fillStyle = colors.surface;
  ctx.fillRect(0, 0, out.width, out.height);

  if (title) {
    ctx.textBaseline = 'top';
    ctx.fillStyle = colors.text;
    ctx.font = `700 ${Math.round(15 * scale)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillText(title, pad, pad, out.width - pad * 2);

    if (subtitle) {
      ctx.fillStyle = colors.muted;
      ctx.font = `500 ${Math.round(12 * scale)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.fillText(subtitle, pad, pad + Math.round(22 * scale), out.width - pad * 2);
    }
  }

  ctx.drawImage(canvas, pad, pad + headerH);

  return new Promise((resolve, reject) => {
    out.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('No se pudo generar la imagen PNG.'));
    }, 'image/png');
  });
}

/**
 * Descarga o comparte una gráfica como archivo PNG con fondo legible.
 */
export async function exportOrShareChart(canvas, {
  filename = 'grafica-horas-extras.png',
  title = 'Gráfica de Horas Extras',
  subtitle = '',
  theme = 'dark',
  mode = 'download'
} = {}) {
  const blob = await renderChartExportBlob(canvas, { title, subtitle, theme });

  if (mode === 'share' && canShareImageFiles()) {
    const file = new File([blob], filename, { type: 'image/png' });
    await navigator.share({
      title,
      files: [file]
    });
    return 'shared';
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}
