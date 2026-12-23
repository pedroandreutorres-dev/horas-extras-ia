import {
  requestPersistentStorage,
  getAllLogs,
  saveLog,
  deleteLog,
  clearDemoLogs,
  clearAllLogs,
  isDemoLog,
  getSettings,
  saveSettings,
  saveEncryptedApiKey,
  getDecryptedApiKey,
  clearEncryptedApiKey,
  hasConfiguredApiKey,
  getChatMemory,
  saveChatMemory,
  clearChatMemory,
  seedDemoData,
  exportToCSV,
  exportBackupJSON,
  importBackupJSON
} from './db.js';

import {
  TYPE_LABELS,
  formatMonthLabel,
  formatFullMonthLabel,
  getAvailableMonths,
  filterLogsByPeriod,
  computeKPIs,
  getPreviousPeriodComparison,
  isValidTimeStr,
  computeHoursBetween,
  addHoursToTime,
  subtractHoursFromTime
} from './analytics.js';

import { updateDashboardCharts, renderChatChart, canShareImageFiles, exportOrShareChart } from './charts.js';

import {
  DEFAULT_GEMINI_MODEL,
  PRESET_GEMINI_MODELS,
  SUPPORTED_GEMINI_MODEL_IDS,
  resolveEffectiveAiMode,
  detectAvailableModels,
  askGeminiAboutOvertime,
  sanitizeErrorMessage
} from './llm.js';

import {
  isDemoProxyConfigured,
  getDemoProxyBaseUrl,
  FEEDBACK_EMAIL
} from './config.js';

const APP_VERSION = 'v0.15 beta';

const state = {
  logs: [],
  settings: getSettings(),
  activeView: 'view-register',
  dashboardPeriod: 'month',
  dashboardSecChart: 'weekday',
  editingId: null,
  lastTimeFieldEdited: null,
  startManuallyEdited: false,
  chatHistory: getChatMemory(),
  deferredInstallPrompt: null,
  detectedModels: []
};

// ==================== UTILIDADES UI ====================

function $(id) {
  return document.getElementById(id);
}

function getTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatNumber(val, decimals = 2) {
  return Number(val || 0).toLocaleString('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function formatHours(val) {
  const n = Number(val || 0);
  return Number.isInteger(n) ? `${n}` : formatNumber(n, 2);
}

function formatReadableDate(isoDate) {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('es-ES', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

let toastTimer = null;
function showToast(message) {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('visible');
  }, 2800);
}

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHTML(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Convierte Markdown básico (tablas, listas, negritas y párrafos) a HTML seguro.
 */
function renderSafeMarkdown(rawText) {
  const safe = escapeHTML(rawText || '');
  const lines = safe.split(/\r?\n/);
  const html = [];
  let inList = false;
  let inTable = false;
  let tableHeaderDone = false;

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  const closeTable = () => {
    if (inTable) {
      html.push('</tbody></table>');
      inTable = false;
      tableHeaderDone = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      closeList();
      closeTable();
      continue;
    }

    // Fila de tabla Markdown
    if (line.startsWith('|') && line.endsWith('|')) {
      closeList();
      const cells = line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());

      // Línea separadora | --- | --- |
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) {
        tableHeaderDone = true;
        continue;
      }

      if (!inTable) {
        inTable = true;
        tableHeaderDone = false;
        html.push('<table><thead><tr>');
        for (const cell of cells) {
          html.push(`<th>${formatInlineMarkdown(cell)}</th>`);
        }
        html.push('</tr></thead><tbody>');
      } else {
        const tag = !tableHeaderDone ? 'th' : 'td';
        html.push('<tr>');
        for (const cell of cells) {
          html.push(`<${tag}>${formatInlineMarkdown(cell)}</${tag}>`);
        }
        html.push('</tr>');
      }
      continue;
    } else {
      closeTable();
    }

    // Elemento de lista (- , * , o 1. )
    const listMatch = line.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${formatInlineMarkdown(listMatch[1])}</li>`);
      continue;
    }

    closeList();

    // Encabezados sencillos
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      html.push(`<p><strong>${formatInlineMarkdown(headingMatch[1])}</strong></p>`);
    } else {
      html.push(`<p>${formatInlineMarkdown(line)}</p>`);
    }
  }

  closeList();
  closeTable();
  return html.join('');
}

// ==================== TEMA Y NAVEGACIÓN ====================

const THEME_ICON_MOON = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const THEME_ICON_SUN = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';

function applyTheme(theme) {
  const isLight = theme === 'light';
  document.body.classList.toggle('light-theme', isLight);
  const toggleBtn = $('btn-toggle-theme');
  if (toggleBtn) {
    toggleBtn.innerHTML = isLight ? THEME_ICON_MOON : THEME_ICON_SUN;
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', isLight ? '#f4f3ef' : '#141413');
  }
}

function updateCurrencySymbols() {
  const sym = state.settings.currency || '€';
  document.querySelectorAll('.currency-symbol').forEach((el) => {
    el.textContent = sym;
  });
}

function switchView(targetId) {
  state.activeView = targetId;

  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === targetId);
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.target === targetId);
  });

  if (targetId === 'view-dashboard') {
    renderDashboard();
  } else if (targetId === 'view-ai') {
    refreshAIStatusBanner();
  } else if (targetId === 'view-settings') {
    refreshSettingsView();
  }
}

// ==================== VISTA 1: REGISTRO E HISTORIAL ====================

function getYesterdayISO() {
  const dt = new Date();
  dt.setDate(dt.getDate() - 1);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function syncQuickDateHighlight() {
  const val = $('entry-date').value;
  $('btn-date-today').classList.toggle('active', val === getTodayISO());
  $('btn-date-yesterday').classList.toggle('active', val === getYesterdayISO());
}

function updateLivePreview() {
  const hours = Number.parseFloat($('entry-hours').value);
  const rateRaw = $('entry-rate').value.trim();
  const rate = rateRaw === '' ? null : Number.parseFloat(rateRaw);
  const clearRateBtn = $('btn-clear-rate');
  const submitBtn = $('btn-submit-entry');
  const currency = state.settings.currency || '€';

  if (clearRateBtn) {
    clearRateBtn.classList.toggle('hidden', rateRaw === '');
  }

  const verb = state.editingId ? 'Actualizar' : 'Guardar';
  if (Number.isFinite(hours) && hours > 0 && hours <= 24) {
    if (rate !== null && Number.isFinite(rate) && rate > 0) {
      submitBtn.textContent = `${verb} ${formatHours(hours)} h · ${formatNumber(hours * rate, 2)} ${currency}`;
    } else {
      submitBtn.textContent = `${verb} ${formatHours(hours)} h`;
    }
  } else {
    submitBtn.textContent = state.editingId ? 'Actualizar registro' : 'Guardar horas';
  }
}

function syncQuickHourHighlight() {
  const val = Number.parseFloat($('entry-hours').value);
  document.querySelectorAll('.quick-hour-btn').forEach((btn) => {
    const btnVal = Number.parseFloat(btn.dataset.hours);
    btn.classList.toggle('active', Number.isFinite(val) && val === btnVal);
  });
}

function updateFormValidity() {
  const dateVal = $('entry-date').value;
  const startVal = $('entry-start').value;
  const endVal = $('entry-end').value;
  const hoursVal = Number.parseFloat($('entry-hours').value);

  const isValid =
    /^\d{4}-\d{2}-\d{2}$/.test(dateVal) &&
    isValidTimeStr(startVal) &&
    isValidTimeStr(endVal) &&
    Number.isFinite(hoursVal) &&
    hoursVal > 0 &&
    hoursVal <= 24;

  $('btn-submit-entry').disabled = !isValid;
  return isValid;
}

function handleStartTimeChange() {
  const start = $('entry-start').value;
  const end = $('entry-end').value;
  const hours = Number.parseFloat($('entry-hours').value);
  const validHours = Number.isFinite(hours) && hours > 0 && hours <= 24;

  state.startManuallyEdited = isValidTimeStr(start);

  if (isValidTimeStr(start)) {
    if ((state.lastTimeFieldEdited === 'hours' && validHours) || (!isValidTimeStr(end) && validHours)) {
      const computedEnd = addHoursToTime(start, hours);
      if (computedEnd) $('entry-end').value = computedEnd;
    } else if (isValidTimeStr(end)) {
      const computedHours = computeHoursBetween(start, end);
      if (computedHours !== null) $('entry-hours').value = computedHours;
    }
    state.lastTimeFieldEdited = 'start';
  }

  syncQuickHourHighlight();
  updateLivePreview();
  updateFormValidity();
}

function handleEndTimeChange() {
  const start = $('entry-start').value;
  const end = $('entry-end').value;
  const hours = Number.parseFloat($('entry-hours').value);
  const validHours = Number.isFinite(hours) && hours > 0 && hours <= 24;

  if (isValidTimeStr(end)) {
    if (
      (state.lastTimeFieldEdited === 'hours' && validHours && (!isValidTimeStr(start) || !state.startManuallyEdited)) ||
      (!isValidTimeStr(start) && validHours)
    ) {
      const computedStart = subtractHoursFromTime(end, hours);
      if (computedStart) $('entry-start').value = computedStart;
    } else if (isValidTimeStr(start)) {
      const computedHours = computeHoursBetween(start, end);
      if (computedHours !== null) $('entry-hours').value = computedHours;
    }
    state.lastTimeFieldEdited = 'end';
  }

  syncQuickHourHighlight();
  updateLivePreview();
  updateFormValidity();
}

function handleHoursChange() {
  const start = $('entry-start').value;
  const end = $('entry-end').value;
  const hours = Number.parseFloat($('entry-hours').value);

  if (Number.isFinite(hours) && hours > 0 && hours <= 24) {
    if (
      (state.lastTimeFieldEdited === 'end' && !state.startManuallyEdited && isValidTimeStr(end)) ||
      (!isValidTimeStr(start) && isValidTimeStr(end))
    ) {
      const computedStart = subtractHoursFromTime(end, hours);
      if (computedStart) $('entry-start').value = computedStart;
    } else if (isValidTimeStr(start)) {
      const computedEnd = addHoursToTime(start, hours);
      if (computedEnd) $('entry-end').value = computedEnd;
    }
    state.lastTimeFieldEdited = 'hours';
  }

  syncQuickHourHighlight();
  updateLivePreview();
  updateFormValidity();
}

function setSelectedType(type) {
  $('entry-type').value = type;
  document.querySelectorAll('#type-selector .type-pill').forEach((pill) => {
    pill.classList.toggle('active', pill.dataset.type === type);
  });
}

function resetEntryForm() {
  state.editingId = null;
  state.lastTimeFieldEdited = null;
  state.startManuallyEdited = false;

  $('entry-id').value = '';
  $('entry-date').value = getTodayISO();
  $('entry-start').value = '18:00';
  $('entry-end').value = '';
  $('entry-hours').value = '';
  $('entry-rate').value = state.settings.defaultHourlyRate !== '' ? state.settings.defaultHourlyRate : '';
  $('entry-notes').value = '';
  setSelectedType('normal');

  $('edit-banner').classList.add('hidden');
  $('form-title').textContent = 'Apuntar horas';
  syncQuickDateHighlight();
  syncQuickHourHighlight();
  updateLivePreview();
  updateFormValidity();
}

function startEditLog(id) {
  const log = state.logs.find((l) => l.id === id);
  if (!log) return;

  state.editingId = log.id;
  state.lastTimeFieldEdited = null;
  state.startManuallyEdited = true;

  const start = log.startTime || '18:00';
  const end = isValidTimeStr(log.endTime) ? log.endTime : addHoursToTime(start, log.hours);

  $('entry-id').value = log.id;
  $('entry-date').value = log.date;
  $('entry-start').value = start;
  $('entry-end').value = end;
  $('entry-hours').value = log.hours;
  $('entry-rate').value = log.hourlyRate !== null && log.hourlyRate !== undefined ? log.hourlyRate : '';
  $('entry-notes').value = log.notes || '';
  setSelectedType(log.type || 'normal');

  $('edit-banner').classList.remove('hidden');
  $('form-title').textContent = 'Editar registro';
  syncQuickDateHighlight();
  syncQuickHourHighlight();
  updateLivePreview();
  updateFormValidity();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderRegisterSummary() {
  const currency = state.settings.currency || '€';
  const target = Number(state.settings.monthlyTargetHours) || 20;
  const monthLogs = filterLogsByPeriod(state.logs, 'month');
  const kpis = computeKPIs(monthLogs);

  $('mini-month-hours').textContent = `${formatHours(kpis.totalHours)} h`;
  $('mini-month-goal').textContent = `Objetivo: ${formatHours(target)} h`;
  const pct = Math.min(100, Math.round((kpis.totalHours / target) * 100));
  $('mini-month-progress').style.width = `${pct}%`;

  $('mini-month-earnings').textContent = `${formatNumber(kpis.totalEarnings, 2)} ${currency}`;
  $('mini-month-sessions').textContent = `${kpis.totalSessions} ${kpis.totalSessions === 1 ? 'registro' : 'registros'} este mes`;
}

function populateMonthFilter() {
  const select = $('filter-month');
  const currentVal = select.value;
  const months = getAvailableMonths(state.logs);

  select.innerHTML = '<option value="all">Todos los meses</option>';
  for (const m of months) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = formatMonthLabel(m);
    select.appendChild(opt);
  }

  if (months.includes(currentVal)) {
    select.value = currentVal;
  } else {
    select.value = 'all';
  }
}

function renderLogsList() {
  const container = $('logs-list');
  const monthFilter = $('filter-month').value;
  const search = $('filter-search').value.trim().toLowerCase();
  const currency = state.settings.currency || '€';

  let filtered = filterLogsByPeriod(state.logs, monthFilter);
  if (search) {
    filtered = filtered.filter((log) => {
      const note = (log.notes || '').toLowerCase();
      const typeLabel = (TYPE_LABELS[log.type] || log.type || '').toLowerCase();
      const dateStr = (log.date || '').toLowerCase();
      return note.includes(search) || typeLabel.includes(search) || dateStr.includes(search);
    });
  }

  $('history-count-label').textContent = `${filtered.length} ${filtered.length === 1 ? 'registro mostrado' : 'registros mostrados'}`;

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        ${state.logs.length === 0
          ? 'Aún no hay horas extras guardadas. Apunta la primera arriba o carga datos Demo desde Ajustes.'
          : 'No hay registros que coincidan con este filtro.'}
      </div>`;
    return;
  }

  const groups = new Map();
  for (const log of filtered) {
    const key = (log.date || '').slice(0, 7) || 'otros';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(log);
  }

  const sectionsHtml = [];
  for (const [monthKey, items] of groups.entries()) {
    const kpis = computeKPIs(items);
    const subtotalEarnings = kpis.totalEarnings > 0
      ? ` · <span class="subtotal-money">${formatNumber(kpis.totalEarnings, 2)} ${escapeHTML(currency)}</span>`
      : '';
    sectionsHtml.push(`
      <div class="month-group-header">
        <span>${escapeHTML(formatFullMonthLabel(monthKey))}</span>
        <span class="month-group-subtotal">${formatHours(kpis.totalHours)} h${subtotalEarnings}</span>
      </div>`);

    for (const log of items) {
      const hasRate = log.hourlyRate !== null && log.hourlyRate !== undefined && log.hourlyRate > 0;
      const total = hasRate ? log.hours * log.hourlyRate : 0;
      const timeRange = log.endTime ? `${log.startTime} - ${log.endTime}` : `Inicio: ${log.startTime || '--:--'}`;
      const typeKey = log.type || 'normal';
      const typeLabel = TYPE_LABELS[typeKey] || 'Normal';
      const noteText = (log.notes || '').trim();
      const noteHtml = noteText
        ? `<span class="log-note" title="${escapeHTML(noteText)}">${escapeHTML(noteText)}</span>`
        : '';
      const demoBadge = isDemoLog(log)
        ? '<span class="badge">Demo</span>'
        : '';

      sectionsHtml.push(`
        <article class="log-item log-type-${escapeHTML(typeKey)}" data-id="${escapeHTML(log.id)}">
          <div class="log-top">
            <div>
              <div class="log-date">${escapeHTML(formatReadableDate(log.date))}</div>
              <div class="log-time">${escapeHTML(timeRange)}</div>
            </div>
            <div class="log-metrics">
              <div class="log-hours">${formatHours(log.hours)} h</div>
              ${hasRate
                ? `<div class="log-money">${formatNumber(total, 2)} ${escapeHTML(currency)} · ${formatNumber(log.hourlyRate, 2)}${escapeHTML(currency)}/h</div>`
                : `<div class="log-money no-rate">Sin precio</div>`}
            </div>
          </div>
          <div class="log-bottom">
            <div class="log-note-wrap">
              <span class="badge badge-${escapeHTML(typeKey)}">${escapeHTML(typeLabel)}</span>
              ${demoBadge}
              ${noteHtml}
            </div>
            <div class="log-actions">
              <button type="button" class="log-icon-btn btn-edit-log" data-id="${escapeHTML(log.id)}" aria-label="Editar" title="Editar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
              </button>
              <button type="button" class="log-icon-btn delete btn-delete-log" data-id="${escapeHTML(log.id)}" aria-label="Borrar" title="Borrar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
              </button>
            </div>
          </div>
        </article>`);
    }
  }

  container.innerHTML = sectionsHtml.join('');
}

// ==================== VISTA 2: DASHBOARD ====================

const SECONDARY_CHART_META = {
  weekday: {
    id: 'chart-weekday',
    title: 'Patrón por día de la semana',
    subtitle: '¿Qué días se acumulan más horas extras?'
  },
  type: {
    id: 'chart-type',
    title: 'Desglose por tipo de hora',
    subtitle: 'Distribución entre normal, fin de semana, festivo y nocturna'
  },
  cumulative: {
    id: 'chart-cumulative',
    title: 'Curva acumulada',
    subtitle: 'Progresión acumulada de horas e ingresos en el periodo'
  }
};

function renderKpiDelta(el, delta, unitLabel, compareLabel, decimals = 2) {
  if (!el) return;
  if (delta === null || delta === undefined) {
    el.className = 'kpi-delta hidden';
    el.textContent = '';
    return;
  }
  const sign = delta > 0 ? '+' : '';
  const formatted = decimals === 0 ? `${Math.round(delta)}` : formatHours(delta);
  const valText = unitLabel === 'h' ? `${sign}${formatted} h` : `${sign}${formatNumber(delta, decimals)} ${unitLabel}`;
  el.textContent = `${valText} ${compareLabel}`;
  el.className = `kpi-delta${delta > 0 ? ' positive' : delta < 0 ? ' negative' : ''}`;
}

function renderDashboard() {
  const currency = state.settings.currency || '€';
  const filtered = filterLogsByPeriod(state.logs, state.dashboardPeriod);

  const emptyEl = $('dashboard-empty');
  const contentEl = $('dashboard-content');

  if (filtered.length === 0) {
    emptyEl.classList.remove('hidden');
    contentEl.classList.add('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  contentEl.classList.remove('hidden');

  const kpis = computeKPIs(filtered);
  const cmp = getPreviousPeriodComparison(state.logs, state.dashboardPeriod);

  $('kpi-total-hours').textContent = `${formatHours(kpis.totalHours)} h`;
  $('kpi-hours-split').textContent =
    kpis.unpaidHours > 0
      ? `${formatHours(kpis.paidHours)} h con tarifa · ${formatHours(kpis.unpaidHours)} h sin precio`
      : `${formatHours(kpis.paidHours)} h con tarifa`;
  renderKpiDelta($('kpi-hours-delta'), cmp ? cmp.hoursDelta : null, 'h', cmp?.label || '');

  $('kpi-total-earnings').textContent = `${formatNumber(kpis.totalEarnings, 2)} ${currency}`;
  $('kpi-earnings-sub').textContent =
    kpis.paidHours > 0 ? `Sobre ${formatHours(kpis.paidHours)} h remuneradas` : 'Sin tarifas registradas';
  renderKpiDelta($('kpi-earnings-delta'), cmp ? cmp.earningsDelta : null, currency, cmp?.label || '', 2);

  $('kpi-avg-rate').textContent =
    kpis.avgHourlyRate > 0 ? `${formatNumber(kpis.avgHourlyRate, 2)} ${currency}` : '—';

  $('kpi-total-days').textContent = `${kpis.totalDays}`;
  $('kpi-total-sessions').textContent = `${kpis.totalSessions} ${kpis.totalSessions === 1 ? 'registro' : 'registros'}`;

  // 3A: Título y metadatos adaptativos de la gráfica principal
  const isDaily = state.dashboardPeriod === 'week' || state.dashboardPeriod === 'month';
  const mainTitle = isDaily ? 'Evolución diaria' : 'Evolución mensual';
  const mainSub = state.dashboardPeriod === 'week'
    ? 'Horas e importe por día de esta semana'
    : state.dashboardPeriod === 'month'
      ? 'Días con actividad en el mes actual'
      : 'Barras de horas e importe acumulado por mes';
  $('main-chart-title').textContent = mainTitle;
  $('main-chart-subtitle').textContent = mainSub;
  $('btn-main-chart-dl').dataset.chartTitle = mainTitle;
  $('btn-main-chart-share').dataset.chartTitle = mainTitle;

  // 3B: Sincronizar pestaña secundaria activa y botones de descarga/compartir
  const activeSec = SECONDARY_CHART_META[state.dashboardSecChart] ? state.dashboardSecChart : 'weekday';
  state.dashboardSecChart = activeSec;
  const secMeta = SECONDARY_CHART_META[activeSec];
  $('sec-chart-title').textContent = secMeta.title;
  $('sec-chart-subtitle').textContent = secMeta.subtitle;
  $('btn-sec-chart-dl').dataset.chartId = secMeta.id;
  $('btn-sec-chart-dl').dataset.chartTitle = secMeta.title;
  $('btn-sec-chart-share').dataset.chartId = secMeta.id;
  $('btn-sec-chart-share').dataset.chartTitle = secMeta.title;

  document.querySelectorAll('#sec-chart-tabs .seg-btn').forEach((btn) => {
    const isActive = btn.dataset.sec === activeSec;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });
  document.querySelectorAll('.sec-chart-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.sec !== activeSec);
  });

  updateDashboardCharts(filtered, state.settings.theme, currency, {
    period: state.dashboardPeriod,
    activeSecondary: activeSec
  });
}

// ==================== VISTA 3: ASISTENTE IA ====================

function getActiveAiMode() {
  return resolveEffectiveAiMode(state.settings, hasConfiguredApiKey());
}

function renderDemoBanners() {
  const onboarding = $('demo-onboarding-banner');
  const activeBanner = $('demo-active-banner');
  const activeText = $('demo-active-text');
  if (!onboarding || !activeBanner) return;

  const totalCount = state.logs.length;
  const demoCount = state.logs.filter((l) => isDemoLog(l)).length;

  onboarding.classList.toggle('hidden', totalCount > 0);
  activeBanner.classList.toggle('hidden', demoCount === 0);
  if (demoCount > 0 && activeText) {
    activeText.textContent = `Modo demo activo (${demoCount} ${demoCount === 1 ? 'registro' : 'registros'} de prueba)`;
  }
}

async function runSeedDemoData() {
  if (state.logs.length > 0 && !confirm('Ya tienes registros guardados. ¿Quieres añadir ~36 registros de prueba para probar gráficas y el chat IA?')) {
    return;
  }
  const count = await seedDemoData();
  await reloadDataAndUI();
  showToast(`${count} registros Demo añadidos`);
}

async function runClearDemoData() {
  const demoCount = state.logs.filter((l) => isDemoLog(l)).length;
  if (demoCount === 0) {
    showToast('No hay datos Demo que quitar');
    return;
  }
  const realCount = state.logs.length - demoCount;
  if (!confirm(`Se quitarán los ${demoCount} registros de prueba (Demo) y se conservarán intactos tus ${realCount} registros reales. ¿Continuar?`)) {
    return;
  }
  const removed = await clearDemoLogs();
  if (state.editingId && !state.logs.some((l) => l.id === state.editingId && !isDemoLog(l))) {
    resetEntryForm();
  }
  await reloadDataAndUI();
  showToast(`${removed} registros Demo eliminados`);
}

function refreshAIStatusBanner() {
  const mode = getActiveAiMode();
  const hasKey = hasConfiguredApiKey();
  const proxyReady = isDemoProxyConfigured();
  const banner = $('ai-key-banner');
  const titleEl = $('ai-banner-title');
  const descEl = $('ai-banner-desc');

  if (mode === 'demo') {
    banner.classList.toggle('hidden', proxyReady);
    if (!proxyReady && titleEl && descEl) {
      titleEl.textContent = 'IA incluida pendiente de activación';
      descEl.textContent = 'Conecta el proxy Cloudflare Worker o cambia a tu propia API Key en Ajustes.';
    }
  } else {
    banner.classList.toggle('hidden', hasKey);
    if (!hasKey && titleEl && descEl) {
      titleEl.textContent = 'Falta tu API Key gratuita de Google Gemini';
      descEl.textContent = 'Configura tu clave de Google AI Studio en Ajustes o activa la IA incluida (Demo).';
    }
  }

  const activeModel = SUPPORTED_GEMINI_MODEL_IDS.has(state.settings.geminiModel)
    ? state.settings.geminiModel
    : DEFAULT_GEMINI_MODEL;
  const modeTag = mode === 'demo' ? 'Demo' : 'Propia';
  $('ai-active-model').textContent = `Modelo: ${activeModel} · ${modeTag}`;
  const completedTurns = Math.floor(state.chatHistory.length / 2);
  $('ai-memory-count').textContent = String(completedTurns);
}

function syncChatEmptyState() {
  const emptyState = $('ai-empty-state');
  const container = $('chat-messages');
  if (!emptyState || !container) return;
  const hasMessages = container.children.length > 0;
  emptyState.classList.toggle('hidden', hasMessages);
}

function restoreChatHistoryUI() {
  const container = $('chat-messages');
  container.innerHTML = '';
  if (state.chatHistory && state.chatHistory.length > 0) {
    for (const msg of state.chatHistory) {
      appendChatBubble({
        role: msg.role === 'user' ? 'user' : 'assistant',
        text: msg.text,
        highlights: msg.highlights || [],
        chart: msg.chart || null,
        fallbackInfo: msg.fallbackInfo || null
      });
    }
  }
  syncChatEmptyState();
}

function slugifyFilename(text) {
  return String(text || 'grafica')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42) || 'grafica';
}

const PERIOD_LABELS = {
  week: 'Esta semana',
  month: 'Este mes',
  '3months': 'Últimos 3 meses',
  year: 'Este año',
  all: 'Todo el historial'
};

async function handleChartExportOrShare({ canvas, title, subtitle = '', mode = 'download' }) {
  try {
    const filename = `grafica-${slugifyFilename(title)}-${getTodayISO()}.png`;
    const result = await exportOrShareChart(canvas, {
      filename,
      title,
      subtitle,
      theme: state.settings.theme,
      mode
    });
    if (result === 'downloaded') {
      showToast('Gráfica descargada en PNG');
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
    showToast(err?.message || 'No se pudo exportar la gráfica');
  }
}

function appendChatBubble({
  role,
  text,
  highlights = [],
  chart = null,
  fallbackInfo = null,
  isLoading = false,
  isBlocked = false
}) {
  const container = $('chat-messages');
  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${role}${isBlocked ? ' blocked' : ''}`;

  if (isLoading) {
    const activeModel = SUPPORTED_GEMINI_MODEL_IDS.has(state.settings.geminiModel)
      ? state.settings.geminiModel
      : DEFAULT_GEMINI_MODEL;
    bubble.innerHTML = `<div class="chat-markdown"><p>Consultando a <strong>${escapeHTML(activeModel)}</strong>...</p></div>`;
    container.appendChild(bubble);
    container.scrollTop = container.scrollHeight;
    return bubble;
  }

  if (role === 'user') {
    bubble.textContent = text;
    container.appendChild(bubble);
    container.scrollTop = container.scrollHeight;
    return bubble;
  }

  // Burbuja del asistente
  if (fallbackInfo && fallbackInfo.to) {
    const fbBadge = document.createElement('div');
    fbBadge.className = 'fallback-pill';
    const reasonText = fallbackInfo.reason ? ` (${fallbackInfo.from} falló por ${fallbackInfo.reason})` : '';
    fbBadge.textContent = `Respaldo automático: ${fallbackInfo.to}${reasonText}`;
    bubble.appendChild(fbBadge);
  }

  if (isBlocked) {
    const guardBadge = document.createElement('div');
    guardBadge.className = 'chat-highlights';
    guardBadge.innerHTML = '<span class="highlight-pill">Consulta fuera de ámbito</span>';
    bubble.appendChild(guardBadge);
  } else if (Array.isArray(highlights) && highlights.length > 0) {
    const hlWrap = document.createElement('div');
    hlWrap.className = 'chat-highlights';
    for (const h of highlights.slice(0, 4)) {
      const pill = document.createElement('span');
      pill.className = 'highlight-pill';
      pill.textContent = h;
      hlWrap.appendChild(pill);
    }
    bubble.appendChild(hlWrap);
  }

  const mdDiv = document.createElement('div');
  mdDiv.className = 'chat-markdown';
  mdDiv.innerHTML = renderSafeMarkdown(text);
  bubble.appendChild(mdDiv);

  if (!isBlocked && chart && chart.should_render && Array.isArray(chart.labels) && chart.labels.length > 0 && Array.isArray(chart.datasets) && chart.datasets.length > 0) {
    const chartBox = document.createElement('div');
    chartBox.className = 'chat-chart-box';

    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'chat-chart-canvas-wrap';
    const canvas = document.createElement('canvas');
    canvasWrap.appendChild(canvas);
    chartBox.appendChild(canvasWrap);

    const actionsRow = document.createElement('div');
    actionsRow.className = 'chat-chart-actions';
    const chartTitle = chart.title || 'Análisis de horas extras';

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'chart-icon-btn';
    dlBtn.title = 'Descargar PNG';
    dlBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/></svg><span>Descargar</span>';
    dlBtn.addEventListener('click', () => {
      handleChartExportOrShare({
        canvas,
        title: chartTitle,
        subtitle: `Generada el ${getTodayISO()}`,
        mode: 'download'
      });
    });
    actionsRow.appendChild(dlBtn);

    if (canShareImageFiles()) {
      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'chart-icon-btn';
      shareBtn.title = 'Compartir imagen';
      shareBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.59 13.51l6.83 3.98"/><path d="M15.41 6.51l-6.82 3.98"/></svg><span>Compartir</span>';
      shareBtn.addEventListener('click', () => {
        handleChartExportOrShare({
          canvas,
          title: chartTitle,
          subtitle: `Generada el ${getTodayISO()}`,
          mode: 'share'
        });
      });
      actionsRow.appendChild(shareBtn);
    }

    chartBox.appendChild(actionsRow);
    bubble.appendChild(chartBox);
    // Renderizar cuando el canvas ya está en el DOM
    requestAnimationFrame(() => {
      renderChatChart(canvas, chart, state.settings.theme);
    });
  }

  container.appendChild(bubble);
  container.scrollTop = container.scrollHeight;
  return bubble;
}

async function handleSendAIChat(questionText) {
  const question = (questionText || '').trim();
  if (!question) return;

  const input = $('ai-prompt-input');
  const sendBtn = $('btn-send-ai');

  input.value = '';
  input.style.height = 'auto';
  sendBtn.disabled = true;

  appendChatBubble({ role: 'user', text: question });
  syncChatEmptyState();
  const loadingBubble = appendChatBubble({ role: 'assistant', isLoading: true });

  try {
    const useDemoProxy = getActiveAiMode() === 'demo';
    const apiKey = useDemoProxy ? '' : await getDecryptedApiKey();
    const response = await askGeminiAboutOvertime({
      question,
      logs: state.logs,
      settings: state.settings,
      apiKey,
      useDemoProxy,
      chatHistory: state.chatHistory
    });

    loadingBubble.remove();

    const isBlocked = response.is_allowed_topic === false || response.blockedByGuardrail;
    const fallbackInfo = response.fallbackUsed
      ? {
          from: response.requestedModel,
          to: response.usedModel,
          reason: response.fallbackReason
        }
      : null;

    appendChatBubble({
      role: 'assistant',
      text: response.answer_markdown,
      highlights: response.highlights,
      chart: response.chart,
      fallbackInfo,
      isBlocked
    });

    // Solo guardamos en la memoria las conversaciones válidas del dominio
    if (!isBlocked) {
      state.chatHistory.push({ role: 'user', text: question });
      state.chatHistory.push({
        role: 'model',
        text: response.answer_markdown,
        highlights: response.highlights || [],
        chart: response.chart || null,
        ...(fallbackInfo ? { fallbackInfo } : {})
      });
      state.chatHistory = saveChatMemory(state.chatHistory);
    }

    if (response.shouldPersistFallbackModel && response.usedModel && response.usedModel !== state.settings.geminiModel) {
      state.settings = saveSettings({ geminiModel: response.usedModel });
      if (state.activeView === 'view-settings') {
        populateModelSelect(state.detectedModels);
      }
      showToast(`Modelo actualizado a ${response.usedModel} (anterior no disponible)`);
    } else if (fallbackInfo) {
      showToast(`Respondido con respaldo: ${response.usedModel}`);
    }
    refreshAIStatusBanner();
  } catch (err) {
    loadingBubble.remove();
    appendChatBubble({
      role: 'assistant',
      text: `**No se pudo completar la consulta:** ${sanitizeErrorMessage(err.message)}`
    });
  } finally {
    sendBtn.disabled = false;
  }
}

// ==================== VISTA 4: AJUSTES ====================

function populateModelSelect(customModels = []) {
  const select = $('set-gemini-model');
  const rawCurrent = state.settings.geminiModel || DEFAULT_GEMINI_MODEL;

  const baseList = customModels.length > 0
    ? customModels.filter((m) => SUPPORTED_GEMINI_MODEL_IDS.has(m.id))
    : PRESET_GEMINI_MODELS;

  const list = baseList.length > 0 ? baseList : PRESET_GEMINI_MODELS;
  const current = list.some((m) => m.id === rawCurrent) ? rawCurrent : list[0].id;

  const seen = new Set();
  select.innerHTML = '';

  for (const m of list) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);

    const isSelected = m.id === current;
    const desc = m.description || PRESET_GEMINI_MODELS.find((p) => p.id === m.id)?.description || '';
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = `${isSelected ? '✓ ' : ''}${m.id}${desc ? ` · ${desc}` : ''}`;
    select.appendChild(opt);
  }

  select.value = current;

  const hintEl = $('set-model-active-hint');
  if (hintEl) {
    hintEl.textContent = `Seleccionado para consultas: ${current}`;
  }
}

async function refreshSettingsView() {
  $('set-default-rate').value = state.settings.defaultHourlyRate !== '' ? state.settings.defaultHourlyRate : '';
  $('set-currency').value = state.settings.currency || '€';
  $('set-monthly-goal').value = state.settings.monthlyTargetHours || 20;

  const mode = getActiveAiMode();
  const proxyReady = isDemoProxyConfigured();

  document.querySelectorAll('#ai-mode-tabs .seg-btn').forEach((btn) => {
    const isActive = btn.dataset.aiMode === mode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });

  const demoPanel = $('ai-demo-mode-panel');
  const ownPanel = $('ai-own-mode-panel');
  const demoBox = $('ai-demo-status-box');
  if (demoPanel && ownPanel) {
    demoPanel.classList.toggle('hidden', mode !== 'demo');
    ownPanel.classList.toggle('hidden', mode !== 'own');
  }
  if (demoBox) {
    if (proxyReady) {
      demoBox.className = 'status-box ok';
      demoBox.textContent = 'IA incluida activa. No necesitas API Key; si un modelo se satura o agota cuota, cambia automáticamente al siguiente.';
    } else {
      demoBox.className = 'status-box err';
      demoBox.textContent = 'La IA incluida aún no está conectada al servidor (js/config.js). Mientras tanto, usa "Mi propia API Key".';
    }
  }

  // Nunca volver a exponer la clave desencriptada en el input del DOM
  const keyInput = $('set-gemini-key');
  keyInput.value = '';
  keyInput.type = 'password';

  const hasKey = hasConfiguredApiKey();
  const vaultStatusEl = $('api-key-vault-status');
  const vaultTextEl = $('api-key-vault-text');

  if (hasKey) {
    const mask = state.settings.apiKeyMask || '****';
    keyInput.placeholder = 'Clave cifrada guardada (escribe otra para reemplazarla)';
    vaultTextEl.textContent = `Clave cifrada con AES-GCM activa (termina en ${mask})`;
    vaultStatusEl.classList.remove('hidden');
  } else {
    keyInput.placeholder = 'AIza...';
    vaultStatusEl.classList.add('hidden');
  }

  populateModelSelect(state.detectedModels);

  const demoCount = state.logs.filter((l) => isDemoLog(l)).length;
  $('db-total-count').textContent = demoCount > 0
    ? `${state.logs.length} registros (${demoCount} Demo)`
    : `${state.logs.length} registros`;

  const clearDemoBtn = $('btn-clear-demo');
  if (demoCount > 0) {
    clearDemoBtn.textContent = `Quitar solo datos Demo (${demoCount})`;
    clearDemoBtn.classList.remove('hidden');
  } else {
    clearDemoBtn.classList.add('hidden');
  }
}

// ==================== REFRESCO GLOBAL ====================

async function reloadDataAndUI() {
  state.logs = await getAllLogs();
  renderRegisterSummary();
  renderDemoBanners();
  populateMonthFilter();
  renderLogsList();
  if (state.activeView === 'view-dashboard') {
    renderDashboard();
  }
  if (state.activeView === 'view-settings') {
    refreshSettingsView();
  }
}

// ==================== MODAL DE FEEDBACK / CONTACTO ====================

const FEEDBACK_CATEGORY_LABELS = {
  sugerencia: 'Sugerencia o mejora',
  error: 'Reporte de fallo',
  opinion: 'Opinión general'
};

function buildFeedbackMailtoUrl() {
  const category = $('fb-category')?.value || 'sugerencia';
  const catLabel = FEEDBACK_CATEGORY_LABELS[category] || 'Sugerencia';
  const message = ($('fb-message')?.value || '').trim();
  const replyEmail = ($('fb-email')?.value || '').trim();
  const subject = `[Mis Horas Extras ${APP_VERSION}] ${catLabel}`;
  const bodyLines = [
    `Tipo: ${catLabel}`,
    `Versión: ${APP_VERSION}`,
    replyEmail ? `Responder a: ${replyEmail}` : '',
    '',
    message
  ].filter((line, idx) => idx === 3 || line !== '');
  return `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyLines.join('\n'))}`;
}

function openFeedbackModal() {
  const modal = $('feedback-modal');
  if (!modal) return;
  $('fb-status').classList.add('hidden');
  $('fb-fallback-actions').classList.add('hidden');
  modal.classList.remove('hidden');
  requestAnimationFrame(() => {
    $('fb-message')?.focus();
  });
}

function closeFeedbackModal() {
  $('feedback-modal')?.classList.add('hidden');
}

async function submitFeedbackForm(e) {
  e.preventDefault();
  const category = $('fb-category').value || 'sugerencia';
  const message = $('fb-message').value.trim();
  const replyEmail = $('fb-email').value.trim();
  const website = $('fb-website').value || '';
  const statusBox = $('fb-status');
  const fallbackBox = $('fb-fallback-actions');
  const submitBtn = $('btn-submit-feedback');

  if (message.length < 5) {
    statusBox.className = 'status-box err';
    statusBox.textContent = 'Escribe al menos 5 caracteres antes de enviar.';
    statusBox.classList.remove('hidden');
    return;
  }

  if (replyEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyEmail)) {
    statusBox.className = 'status-box err';
    statusBox.textContent = 'Introduce un correo válido o déjalo vacío.';
    statusBox.classList.remove('hidden');
    return;
  }

  if (!isDemoProxyConfigured()) {
    statusBox.className = 'status-box';
    statusBox.textContent = 'El envío directo aún no está conectado en el servidor. Puedes enviarlo en un toque con tu app de correo:';
    statusBox.classList.remove('hidden');
    fallbackBox.classList.remove('hidden');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Enviando...';
  statusBox.classList.add('hidden');
  fallbackBox.classList.add('hidden');

  try {
    const res = await fetch(`${getDemoProxyBaseUrl()}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category,
        message,
        replyEmail,
        appVersion: APP_VERSION,
        website
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || 'No se pudo enviar el comentario en este momento.');
    }

    $('feedback-form').reset();
    closeFeedbackModal();
    showToast('Comentario enviado. Gracias por ayudar a mejorar la beta.');
  } catch (err) {
    statusBox.className = 'status-box err';
    statusBox.textContent = err?.message || 'No se pudo enviar el comentario. Puedes enviarlo por correo:';
    statusBox.classList.remove('hidden');
    fallbackBox.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Enviar comentario';
  }
}

// ==================== INICIALIZACIÓN Y EVENTOS ====================

function bindEvents() {
  // Navegación inferior
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.target));
  });

  // Cambio de tema
  $('btn-toggle-theme').addEventListener('click', () => {
    const next = state.settings.theme === 'light' ? 'dark' : 'light';
    state.settings = saveSettings({ theme: next });
    applyTheme(next);
    if (state.activeView === 'view-dashboard') {
      renderDashboard();
    }
  });

  // Botón instalar PWA
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('btn-install-pwa').classList.remove('hidden');
  });

  $('btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    const { outcome } = await state.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      $('btn-install-pwa').classList.add('hidden');
      showToast('App instalada en tu dispositivo');
    }
    state.deferredInstallPrompt = null;
  });

  // Formulario de horas extras
  const handleDateChange = () => {
    syncQuickDateHighlight();
    updateFormValidity();
  };
  $('entry-date').addEventListener('input', handleDateChange);
  $('entry-date').addEventListener('change', handleDateChange);

  $('btn-date-today').addEventListener('click', () => {
    $('entry-date').value = getTodayISO();
    handleDateChange();
  });
  $('btn-date-yesterday').addEventListener('click', () => {
    $('entry-date').value = getYesterdayISO();
    handleDateChange();
  });

  $('entry-start').addEventListener('input', handleStartTimeChange);
  $('entry-start').addEventListener('change', handleStartTimeChange);

  $('entry-end').addEventListener('input', handleEndTimeChange);
  $('entry-end').addEventListener('change', handleEndTimeChange);

  $('entry-hours').addEventListener('input', handleHoursChange);
  $('entry-hours').addEventListener('change', handleHoursChange);

  $('entry-rate').addEventListener('input', updateLivePreview);

  document.querySelectorAll('.quick-hour-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('entry-hours').value = btn.dataset.hours;
      handleHoursChange();
    });
  });

  $('btn-clear-rate').addEventListener('click', () => {
    $('entry-rate').value = '';
    updateLivePreview();
  });

  document.querySelectorAll('#type-selector .type-pill').forEach((pill) => {
    pill.addEventListener('click', () => setSelectedType(pill.dataset.type));
  });

  $('btn-cancel-edit').addEventListener('click', () => {
    resetEntryForm();
    showToast('Edición cancelada');
  });

  $('overtime-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!updateFormValidity()) {
      showToast('Completa Fecha, Hora de inicio, Hora de fin y Horas totales.');
      return;
    }
    try {
      const existing = state.editingId ? state.logs.find((l) => l.id === state.editingId) : null;
      await saveLog({
        id: state.editingId || undefined,
        createdAt: existing?.createdAt,
        date: $('entry-date').value,
        startTime: $('entry-start').value,
        endTime: $('entry-end').value,
        hours: $('entry-hours').value,
        hourlyRate: $('entry-rate').value.trim(),
        type: $('entry-type').value,
        notes: $('entry-notes').value
      });

      const wasEditing = Boolean(state.editingId);
      resetEntryForm();
      await reloadDataAndUI();
      showToast(wasEditing ? 'Registro actualizado' : 'Horas extras guardadas');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Filtros e historial (delegación de eventos para Editar / Borrar)
  $('filter-month').addEventListener('change', renderLogsList);
  $('filter-search').addEventListener('input', renderLogsList);

  $('logs-list').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('.btn-edit-log');
    if (editBtn) {
      startEditLog(editBtn.dataset.id);
      return;
    }

    const delBtn = e.target.closest('.btn-delete-log');
    if (delBtn) {
      const id = delBtn.dataset.id;
      if (confirm('¿Seguro que quieres eliminar este registro?')) {
        await deleteLog(id);
        if (state.editingId === id) resetEntryForm();
        await reloadDataAndUI();
        showToast('Registro eliminado');
      }
    }
  });

  // Dashboard periodos, selector segmentado y exportación de gráficas
  document.querySelectorAll('#dashboard-periods .period-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      state.dashboardPeriod = pill.dataset.period;
      document.querySelectorAll('#dashboard-periods .period-pill').forEach((p) => {
        p.classList.toggle('active', p === pill);
      });
      renderDashboard();
    });
  });

  document.querySelectorAll('#sec-chart-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.dashboardSecChart = btn.dataset.sec;
      renderDashboard();
    });
  });

  $('dashboard-content').addEventListener('click', (e) => {
    const dlBtn = e.target.closest('.btn-chart-download');
    const shareBtn = e.target.closest('.btn-chart-share');
    const btn = dlBtn || shareBtn;
    if (!btn) return;

    const canvas = $(btn.dataset.chartId);
    const title = btn.dataset.chartTitle || 'Gráfica';
    const periodText = PERIOD_LABELS[state.dashboardPeriod] || '';
    const subtitle = periodText ? `${periodText} · ${getTodayISO()}` : getTodayISO();

    handleChartExportOrShare({
      canvas,
      title,
      subtitle,
      mode: shareBtn ? 'share' : 'download'
    });
  });

  // Asistente IA
  $('btn-ai-go-settings').addEventListener('click', () => switchView('view-settings'));

  $('btn-clear-chat').addEventListener('click', () => {
    clearChatMemory();
    state.chatHistory = [];
    restoreChatHistoryUI();
    refreshAIStatusBanner();
    showToast('Chat y memoria reiniciados');
  });

  document.querySelectorAll('#ai-quick-prompts .prompt-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      handleSendAIChat(chip.dataset.prompt);
    });
  });

  const aiTextarea = $('ai-prompt-input');
  aiTextarea.addEventListener('input', () => {
    aiTextarea.style.height = 'auto';
    aiTextarea.style.height = `${Math.min(aiTextarea.scrollHeight, 110)}px`;
  });

  aiTextarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('ai-chat-form').requestSubmit();
    }
  });

  $('ai-chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleSendAIChat(aiTextarea.value);
  });

  // Ajustes: preferencias
  $('settings-prefs-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const rateVal = $('set-default-rate').value.trim();
    const goalVal = Number.parseFloat($('set-monthly-goal').value) || 20;
    const currency = $('set-currency').value || '€';

    state.settings = saveSettings({
      defaultHourlyRate: rateVal === '' ? '' : Number.parseFloat(rateVal),
      monthlyTargetHours: goalVal,
      currency
    });

    updateCurrencySymbols();
    if (!state.editingId && $('entry-rate').value.trim() === '') {
      $('entry-rate').value = state.settings.defaultHourlyRate;
      updateLivePreview();
    }
    renderRegisterSummary();
    renderLogsList();
    showToast('Preferencias guardadas');
  });

  // Botón feedback en cabecera y modal
  $('btn-header-feedback')?.addEventListener('click', openFeedbackModal);
  $('btn-open-feedback')?.addEventListener('click', openFeedbackModal);
  $('btn-close-feedback')?.addEventListener('click', closeFeedbackModal);
  $('feedback-modal')?.addEventListener('click', (e) => {
    if (e.target === $('feedback-modal')) closeFeedbackModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('feedback-modal')?.classList.contains('hidden')) {
      closeFeedbackModal();
    }
  });
  $('feedback-form')?.addEventListener('submit', submitFeedbackForm);
  $('btn-fb-mailto')?.addEventListener('click', () => {
    window.location.href = buildFeedbackMailtoUrl();
  });
  $('btn-fb-copy-email')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(FEEDBACK_EMAIL);
      showToast('Correo copiado al portapapeles');
    } catch {
      showToast(`Correo: ${FEEDBACK_EMAIL}`);
    }
  });

  // Banners de onboarding / quitar demo en pestaña Registro
  $('btn-onboarding-load-demo')?.addEventListener('click', runSeedDemoData);
  $('btn-banner-clear-demo')?.addEventListener('click', runClearDemoData);

  // Ajustes: modo IA (IA incluida vs propia API Key)
  document.querySelectorAll('#ai-mode-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextMode = btn.dataset.aiMode === 'own' ? 'own' : 'demo';
      state.settings = saveSettings({ aiMode: nextMode });
      await refreshSettingsView();
      refreshAIStatusBanner();
      showToast(nextMode === 'demo' ? 'Modo IA: incluida (Demo)' : 'Modo IA: propia API Key');
    });
  });

  // Ajustes: Gemini IA (con cifrado AES-GCM en bóveda)
  $('btn-toggle-key-vis').addEventListener('click', () => {
    const input = $('set-gemini-key');
    input.type = input.type === 'password' ? 'text' : 'password';
  });

  $('set-gemini-model').addEventListener('change', () => {
    const chosenModel = $('set-gemini-model').value;
    state.settings = saveSettings({ geminiModel: chosenModel });
    populateModelSelect(state.detectedModels);
    refreshAIStatusBanner();
    showToast(`Modelo cambiado a ${chosenModel}`);
  });

  $('settings-ai-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btn-save-verify-ai');
    const statusBox = $('ai-detect-status');
    const typedKey = $('set-gemini-key').value.trim();
    const selectedBefore = $('set-gemini-model').value;

    btn.disabled = true;
    btn.textContent = 'Guardando y comprobando...';
    statusBox.className = 'status-box';
    statusBox.classList.remove('hidden');
    statusBox.textContent = 'Verificando API Key y modelos compatibles...';

    try {
      let activeKey = typedKey;
      if (activeKey) {
        await saveEncryptedApiKey(activeKey);
        $('set-gemini-key').value = '';
      } else {
        activeKey = await getDecryptedApiKey();
      }

      const models = await detectAvailableModels(activeKey);
      state.detectedModels = models;

      // Respetar el modelo elegido por el usuario si sigue disponible con su clave
      const chosenModel = models.some((m) => m.id === selectedBefore)
        ? selectedBefore
        : (models.find((m) => m.verified) || models[0]).id;

      state.settings = saveSettings({
        geminiModel: chosenModel,
        aiMode: 'own'
      });

      await refreshSettingsView();
      refreshAIStatusBanner();

      const verifiedCount = models.filter((m) => m.verified).length;
      statusBox.className = 'status-box ok';
      statusBox.textContent = `API Key cifrada y verificada. Modelo activo: ${chosenModel} (${verifiedCount}/${models.length} compatibles confirmados).`;
      showToast('Configuración IA guardada y verificada');
    } catch (err) {
      state.settings = getSettings();
      await refreshSettingsView();
      refreshAIStatusBanner();
      statusBox.className = 'status-box err';
      statusBox.textContent = `Error: ${sanitizeErrorMessage(err.message, typedKey)}`;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar y comprobar API Key';
    }
  });

  $('btn-clear-api-key').addEventListener('click', async () => {
    if (!confirm('¿Seguro que quieres borrar tu API Key cifrada de este dispositivo?')) return;
    await clearEncryptedApiKey();
    state.settings = isDemoProxyConfigured()
      ? saveSettings({ aiMode: 'auto' })
      : getSettings();
    $('ai-detect-status').classList.add('hidden');
    await refreshSettingsView();
    refreshAIStatusBanner();
    showToast('API Key eliminada de la bóveda');
  });

  // Ajustes: Exportar / Importar / Demo / Limpiar
  $('btn-export-csv').addEventListener('click', () => {
    if (state.logs.length === 0) {
      showToast('No hay registros para exportar');
      return;
    }
    const csv = exportToCSV(state.logs, state.settings.currency || '€');
    downloadTextFile(`horas-extras-${getTodayISO()}.csv`, csv, 'text/csv;charset=utf-8;');
    showToast('Excel (CSV) descargado');
  });

  $('btn-export-json').addEventListener('click', () => {
    const json = exportBackupJSON(state.logs, state.settings);
    downloadTextFile(`backup-horas-extras-${getTodayISO()}.json`, json, 'application/json');
    showToast('Copia de seguridad descargada');
  });

  $('btn-import-json').addEventListener('click', () => {
    $('input-import-file').click();
  });

  $('input-import-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const replaceExisting = state.logs.length > 0
        ? confirm('¿Quieres REEMPLAZAR los registros actuales por la copia?\n\nPulsa Aceptar para reemplazar, o Cancelar para combinarlos.')
        : true;
      const count = await importBackupJSON(text, { replaceExisting });
      state.settings = getSettings();
      applyTheme(state.settings.theme);
      updateCurrencySymbols();
      await reloadDataAndUI();
      showToast(`${count} registros restaurados`);
    } catch (err) {
      showToast(err.message);
    } finally {
      e.target.value = '';
    }
  });

  $('btn-seed-demo').addEventListener('click', runSeedDemoData);

  $('btn-clear-demo').addEventListener('click', runClearDemoData);

  $('btn-clear-db').addEventListener('click', async () => {
    if (state.logs.length === 0) {
      showToast('La base de datos ya está vacía');
      return;
    }
    if (!confirm('Se borrarán TODOS los registros de horas extras de este dispositivo. ¿Continuar?')) {
      return;
    }
    if (!confirm('Última confirmación: esta acción no se puede deshacer si no descargaste copia JSON. ¿Borrar todo?')) {
      return;
    }
    await clearAllLogs();
    resetEntryForm();
    await reloadDataAndUI();
    showToast('Todos los registros han sido borrados');
  });
}

async function init() {
  applyTheme(state.settings.theme);
  const versionEl = $('app-version-label');
  if (versionEl) versionEl.textContent = APP_VERSION;
  updateCurrencySymbols();
  resetEntryForm();
  bindEvents();

  if (canShareImageFiles()) {
    document.querySelectorAll('.btn-chart-share').forEach((btn) => {
      btn.classList.remove('hidden');
    });
  }

  // Migrar automáticamente cualquier clave antigua en localStorage hacia la bóveda AES-GCM
  try {
    await getDecryptedApiKey();
    state.settings = getSettings();
  } catch {
    // No bloquear arranque si el navegador restringe crypto_vault
  }

  // Solicitar almacenamiento persistente para proteger los datos en Android
  await requestPersistentStorage();

  // Registrar Service Worker para funcionamiento offline e instalación PWA
  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swReloading = false;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !swReloading) {
        swReloading = true;
        window.location.reload();
      }
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            reg.update().catch(() => {});
          }
        });
      })
      .catch(() => {});
  }

  await reloadDataAndUI();
  restoreChatHistoryUI();
  refreshAIStatusBanner();
}

init();
