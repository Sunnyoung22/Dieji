/* ==========================================================================
   蝶迹 · app.js
   UI, routing, forms and interactions. Built as a small dependency-free SPA.
   ========================================================================== */
(function () {
  'use strict';

  const C = window.JK.const;
  const U = window.JK.utils;
  const M = window.JK.model;
  const INDICATORS = C.INDICATORS;
  const INDICATOR_ORDER = C.INDICATOR_ORDER;
  const PRIMARY_INDICATORS = C.PRIMARY_INDICATORS;
  const SYMPTOMS = C.SYMPTOMS;
  const FLAGS = C.FLAGS;
  const FEELINGS = C.FEELINGS;
  const SEVERITY = C.SEVERITY;
  const MED_CATEGORIES = C.MED_CATEGORIES;

  /* ------------------------------------------------------------------------
     App state
     ------------------------------------------------------------------------ */
  const pages = JK.pages;
  const home = JK.home || (pages?.paired ? pages : null);
  if (document.documentElement.hasAttribute('data-home') && !home) return;
  let state = home ? home.loadState() : JK.data.loadState();
  if (home && !state) {
    if (pages) pages.storageProblem();
    return;
  }
  const initialLoadIssue = JK.data.getLoadStateIssue();
  let storageOK = true;
  try {
    const probe = '__jkc_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
  } catch (error) {
    storageOK = false;
  }

  const embeddedProfile = document.getElementById('local-profile');
  if (!state) {
    state = embeddedProfile ? JK.data.normalizeState(JSON.parse(embeddedProfile.textContent)) : JK.data.buildDemoState();
    // Do not overwrite a parser-recoverable raw record before the user has had
    // a chance to preserve it from Settings.
    if (storageOK && !(initialLoadIssue && initialLoadIssue.type === 'corrupt')) {
      JK.data.saveState(state);
    }
  }

  let currentRoute = '';
  let recordFilters = { query: '', onlyAbnormal: false };
  let trendState = { indicator: 'TSH', days: 365 };
  let chartInstances = [];
  let chartAnimationDisabled = false;
  let homeMetric = 'FT3';
  let renderSerial = 0;
  let lastImport = null;
  let renderedDay = '';
  let modalStack = [];
  let toastTimer = null;

  const appEl = document.getElementById('app');
  const modalRoot = document.getElementById('modalRoot');
  const toastRegion = document.getElementById('toastRegion');
  const demoBanner = document.getElementById('demoBanner');
  const storageIssueBanner = document.getElementById('storageIssueBanner');
  const journey = JK.makeJourney({ read: () => state, esc, icon, button, pageHead, openModal, confirmDialog,
    showFormError, finishSave, showToast, downloadFile, refresh: () => renderRoute({ preserveScroll:true, silent:true }) });

  /* ------------------------------------------------------------------------
     Generic helpers
     ------------------------------------------------------------------------ */
  const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  function esc(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch]);
  }

  function icon(name, extraClass) {
    return `<svg class="icon${extraClass ? ' ' + extraClass : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  function indicatorKindText(key) {
    const meta = INDICATORS[key];
    if (!meta) return '';
    if (meta.antibody) return '抗体阈值';
    if (key === 'TT4' || key === 'TT3') return '总量指标';
    return '';
  }

  function nl2br(value) {
    return esc(value).replace(/\n/g, '<br>');
  }

  function isDemo() { return Boolean(state.meta && state.meta.demo); }

  function todayKey() { return U.todayKey(); }

  function persist(quiet) {
    const ok = home ? home.saveState(state) : JK.data.saveState(state);
    storageOK = ok;
    if (!ok && !quiet) {
      storageOK = false;
      showToast('浏览器阻止了本地存储，关闭页面后新数据可能会丢失。请先导出备份。', 'warning', 7000);
    }
    updateChrome();
    return ok;
  }

  function pageDateLabel(key) {
    if (!key) return '—';
    const currentYear = new Date().getFullYear();
    const parsed = U.fromDateKey(key);
    return U.formatDate(key, { year: parsed && parsed.getFullYear() !== currentYear });
  }

  function dateWithWeekday(key) {
    return `${pageDateLabel(key)} · ${U.weekdayCN(key)}`;
  }

  function relativeDate(key) {
    if (!key) return '';
    const diff = U.daysBetween(key, todayKey());
    if (diff === null) return '';
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff > 1 && diff < 30) return `${diff} 天前`;
    return pageDateLabel(key);
  }

  function greeting() {
    const hour = new Date().getHours();
    if (hour < 5) return '夜深了';
    if (hour < 11) return '早上好';
    if (hour < 13) return '中午好';
    if (hour < 18) return '下午好';
    return '晚上好';
  }

  function initials(name) {
    if (!name) return '甲';
    const trimmed = String(name).trim();
    if (!trimmed) return '甲';
    return trimmed.slice(0, 1).toUpperCase();
  }

  function statusPill(status, indicatorKey, extraClass) {
    const tone = M.statusTone(status);
    const label = M.statusCopy(status, indicatorKey);
    return `<span class="status-badge status-${tone}${extraClass ? ' ' + extraClass : ''}"><span class="status-dot"></span>${esc(label)}</span>`;
  }

  function toneForStatus(status) { return M.statusTone(status); }

  function coreResultPill(summary, detailed) {
    if (!summary || !summary.total) return '<span class="result-pill neutral">无核心指标</span>';
    if (summary.out > 0) {
      return `<span class="result-pill watch">${summary.out} 项${detailed ? '核心指标' : ''}偏离</span>`;
    }
    if (summary.uncertain) return '<span class="result-pill neutral">部分结果待核对</span>';
    if (summary.total < PRIMARY_INDICATORS.length) return `<span class="result-pill good">已测 ${summary.total} 项参考内</span>`;
    return '<span class="result-pill good">核心指标参考内</span>';
  }

  function deltaMarkup(indicatorKey, latestValue, previousValue, unit) {
    if (latestValue === null || latestValue === undefined) return '<span class="delta-empty">—</span>';
    if (previousValue === null || previousValue === undefined) return '<span class="delta-empty">首次记录</span>';
    const diff = Number(latestValue) - Number(previousValue);
    if (diff === 0) return '<span class="delta-empty">与上次持平</span>';
    const direction = diff > 0 ? '↑' : '↓';
    const valueText = esc(U.formatEntry({ value: Math.abs(diff) }, indicatorKey));
    return `<span class="delta-value"><span class="delta-arrow">${direction}</span>${valueText}${unit ? `<span class="delta-unit">${esc(unit)}</span>` : ''}<span class="delta-label">较上次</span></span>`;
  }

  function button(action, label, options) {
    const opts = options || {};
    const cls = `btn ${opts.variant ? 'btn-' + opts.variant : 'btn-secondary'}${opts.size ? ' btn-' + opts.size : ''}${opts.className ? ' ' + opts.className : ''}`;
    const attrs = [
      `type="${opts.type || 'button'}"`,
      `class="${cls}"`,
      action ? `data-action="${esc(action)}"` : '',
      opts.id ? `data-id="${esc(opts.id)}"` : '',
      opts.ariaLabel ? `aria-label="${esc(opts.ariaLabel)}"` : '',
      opts.attrs || ''
    ].filter(Boolean).join(' ');
    return `<button ${attrs}>${opts.icon ? icon(opts.icon) : ''}${label ? `<span>${label}</span>` : ''}</button>`;
  }

  function emptyBlock(options) {
    const opts = options || {};
    return `
      <div class="empty-block${opts.compact ? ' empty-block-compact' : ''}">
        <span class="empty-icon">${icon(opts.icon || 'sparkles')}</span>
        <h3>${esc(opts.title || '还没有记录')}</h3>
        ${opts.text ? `<p>${opts.text}</p>` : ''}
        ${opts.action || ''}
      </div>`;
  }

  function pageHead(options) {
    return `
      <header class="page-head">
        <div class="page-head-copy">
          ${options.eyebrow ? `<p class="eyebrow"><span class="eyebrow-mark"></span>${options.eyebrow}</p>` : ''}
          <h1>${options.title}</h1>
          ${options.subtitle ? `<p class="page-subtitle">${options.subtitle}</p>` : ''}
        </div>
        ${options.actions ? `<div class="page-actions">${options.actions}</div>` : ''}
      </header>`;
  }

  function cardHeader(title, subtitle, actionMarkup, iconName) {
    return `
      <header class="card-heading">
        <div class="card-heading-copy">
          <div class="card-title-line">${iconName ? `<span class="card-title-icon">${icon(iconName)}</span>` : ''}<h2>${title}</h2>${subtitle ? `<span class="card-subtitle">${subtitle}</span>` : ''}</div>
        </div>
        ${actionMarkup ? `<div class="card-heading-action">${actionMarkup}</div>` : ''}
      </header>`;
  }

  /* ------------------------------------------------------------------------
     Chrome: sidebar, demo state, active navigation
     ------------------------------------------------------------------------ */
  const ROUTE_META = {
    overview: { title: '总览', documentTitle: '蝶迹 · 甲亢随访' },
    journey: { title: '病程回顾' },
    trends: { title: '指标趋势' },
    records: { title: '检查记录' },
    medications: { title: '用药与安全' },
    visits: { title: '复查与就诊' },
    learn: { title: '健康知识' },
    settings: { title: '个人与设置' },
    summary: { title: '就诊摘要' }
  };

  function updateChrome() {
    const profile = state.profile || {};
    const displayName = profile.name || '我的档案';
    const diagnosis = profile.diagnosis || '还没有填写诊断';
    const sidebarName = document.getElementById('sidebarName');
    const sidebarDiagnosis = document.getElementById('sidebarDiagnosis');
    const sidebarAvatar = document.getElementById('sidebarAvatar');
    if (sidebarName) sidebarName.textContent = displayName;
    if (sidebarDiagnosis) sidebarDiagnosis.textContent = diagnosis;
    if (sidebarAvatar) sidebarAvatar.innerHTML = profile.name ? esc(initials(profile.name)) : icon('user');

    const demo = isDemo();
    ['sidebarDemoTag', 'mobileDemoTag'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = !demo;
    });
    if (demoBanner) demoBanner.hidden = !demo;
    if (storageIssueBanner) {
      const hasCorruptIssue = Boolean(initialLoadIssue && initialLoadIssue.type === 'corrupt');
      storageIssueBanner.hidden = Boolean(storageOK && !hasCorruptIssue);
      if (!storageOK) {
        const copy = storageIssueBanner.querySelector('[data-storage-issue-copy]');
        if (copy) copy.textContent = '此浏览器无法保存记录。请立即到设置导出完整备份，避免关闭后丢失。';
      }
      if (hasCorruptIssue) {
        const copy = storageIssueBanner.querySelector('[data-storage-issue-copy]');
        if (copy) {
          copy.textContent = initialLoadIssue.recoverySaved
            ? '本地记录读取失败。原始内容已在「个人与设置」中保留，可下载恢复副本后再继续录入。'
            : '本地记录读取失败，且浏览器未能保留原始副本。建议先导出当前可见数据，再继续。';
        }
      }
    }

    document.querySelectorAll('[data-nav]').forEach((link) => {
      const nav = link.getAttribute('data-nav');
      let active = nav === currentRoute;
      if (link.closest('.mobile-nav')) {
        if (nav === 'more' && ['records','journey','visits', 'learn', 'settings', 'summary'].includes(currentRoute)) active = true;
      }
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });

    const routeMeta = ROUTE_META[currentRoute] || ROUTE_META.overview;
    document.title = (routeMeta.documentTitle || `蝶迹 · ${routeMeta.title}`) + (embeddedProfile ? ' · 个人版' : '');
  }

  /* ------------------------------------------------------------------------
     Charters
     ------------------------------------------------------------------------ */
  function mountChart(container, config) {
    if (!container) return null;
    const chart = JK.charts.mountLineChart(container, config);
    if (chart) chartInstances.push(chart);
    return chart;
  }

  function cleanupCharts() {
    chartInstances.forEach((chart) => {
      try { chart.destroy(); } catch (error) { /* already removed */ }
    });
    chartInstances = [];
  }

  function chartHeight(full) {
    if (window.innerWidth < 640) return full ? 270 : 190;
    return full ? 345 : 205;
  }

  /* ------------------------------------------------------------------------
     OVERVIEW PAGE
     ------------------------------------------------------------------------ */
  function renderOverview() {
    const today = todayKey();
    const day = state.profile.diagnosedAt && U.daysBetween(state.profile.diagnosedAt, today);
    const latest = M.latestCoreRecord(state);
    const head = pageHead({
      eyebrow: `${U.formatDate(today, {year:true})} · ${U.weekdayCN(today)}${Number.isInteger(day) && day >= 0 ? '　/　确诊第 ' + (day+1) + ' 天' : ''}`,
      title: greeting() + (state.profile.name ? '，' + esc(state.profile.name) : ''),
      actions: `<a class="btn btn-secondary quick-summary" href="#/summary">${icon('file')}就诊摘要</a>
        ${button('new-daily', '记录状态', { icon:'activity' })}
        ${button('new-lab', '记录化验', { variant:'primary', icon:'plus' })}`
    });
    const daily = M.latestDaily(state);
    const warnings = daily?.date === today ? dailyWarnings(daily.flags || []) : [];
    return `<div class="page overview-page">${head}
      ${warnings.length ? `<section class="now-alert" role="alert">${icon('alert')}<div>${warnings}</div></section>` : ''}
      <div class="care-grid">
        ${renderHero(latest)}
        ${renderMedsWidget()}
        ${renderNextVisitWidget()}
        ${renderAntibodies()}
        ${renderDailyWidget()}
        ${renderInsightsWidget()}
        ${renderRecentRecords()}
      </div>
    </div>`;
  }

  function renderHero(latest) {
    const open = latest ? `<button type="button" class="mini-link as-button" data-action="open-record" data-id="${esc(latest.id)}">查看报告 ${icon('chevron-right')}</button>` : '';
    const head = `<div class="care-heading"><h2>最近甲功</h2>${latest ? `<time>${latest.date.replaceAll('-', '.')}</time>` : ''}${open}</div>`;
    if (!latest) return `<section class="card thyroid-focus">${head}${emptyBlock({icon:'trend',title:'还没有核心甲功记录',text:'录入 FT3、FT4 或 TSH 后，可在这里切换指标、查看趋势。',action:button('new-lab', '记录化验', {variant:'primary',icon:'plus'})})}</section>`;
    const keys = ['FT3','FT4','TSH'];
    const entry = key => M.getEntry(latest, key);
    const key = entry(homeMetric) ? homeMetric : keys.find(entry);
    const points = M.seriesFor(state, key, 0).slice(-10);
    const previous = M.sortedRecords(state, false).find(r => r.id !== latest.id && M.getEntry(r,key));
    const delta = M.compareEntries(latest, previous, key);
    const change = !previous ? '首次记录' : delta == null ? '与上次结果不宜直接相减' :
      `较 ${U.formatMonthDay(previous.date)} ${delta === 0 ? '持平' : (delta > 0 ? '升高 ' : '降低 ') + U.formatNumber(Math.abs(delta), key) + ' ' + INDICATORS[key].unit}`;
    return `<section class="card thyroid-focus">
      ${head}
      <div class="thyroid-metrics" role="group" aria-label="切换甲功趋势指标">
        ${keys.map(k => {
          const val = entry(k);
          const status = M.entryStatus(latest,k);
          const hint = {high:'↑ 偏高',low:'↓ 偏低','in-range':'范围内',unknown:'待核对'}[status] || '未测';
          return `<button type="button" data-action="home-metric" data-key="${k}" aria-pressed="${k===key}" ${val?'':'disabled'} class="number-tab">
            <span class="metric-line">${k}<small class="ink-${toneForStatus(status)}">${val?hint:'未测'}</small></span>
            <span class="metric-reading"><b>${esc(U.formatEntry(val,k))}</b> <small>${esc(INDICATORS[k].unit)}</small></span>
            <span class="metric-limit">${val ? '参考 '+esc(U.formatEntryRange(val,k)) : '本次未检'}</span>
          </button>`;
        }).join('')}
      </div>
      <div class="curve-label"><strong>${key} 趋势</strong><span>${points.length} 次检查</span><span class="band-label">各次参考范围</span></div>
      <div id="heroTrendChart" class="care-plot" data-indicator="${key}"></div>
      <div class="curve-foot"><span>${esc(change)}</span>
      <button type="button" class="mini-link as-button" data-action="home-trend" data-key="${key}">完整趋势 ${icon('arrow-right')}</button></div>
    </section>`;
  }

  function renderAntibodies() {
    const records = M.sortedRecords(state,false);
    const rows = ['TRAb','TPOAb','TgAb'].map(k=>{
      const r = records.find(row=>M.getEntry(row,k));
      if (!r) return '';
      const val = M.getEntry(r,k);
      return `<button type="button" class="antibody-read" data-action="home-trend" data-key="${k}">
        <span>${k}<small>${r.date}</small></span>
        <span class="ab-result">${esc(U.formatEntry(val,k))} <small>${esc(INDICATORS[k].unit)}</small></span>
        <span class="ab-ref">参考 ${esc(U.formatEntryRange(val,k))}</span>
        <span class="ink-${toneForStatus(M.entryStatus(r,k))}">${esc(M.statusCopy(M.entryStatus(r,k),k))}</span>${icon('chevron-right')}</button>`;
    }).join('');
    return `<section class="card antibody-board">${cardHeader('抗体追踪','各指标最近一次结果','<a class="mini-link" href="#/journey">病程回顾 '+icon('arrow-right')+'</a>','records')}
      ${rows || emptyBlock({compact:true,icon:'records',title:'暂无抗体记录',text:'在化验单的甲状腺抗体一栏，可单独录入 TRAb、TPOAb 或 TgAb。',action:button('new-lab','添加检查',{size:'sm'})})}
    </section>`;
  }

  function renderNextVisitWidget() {
    const visit = M.upcomingVisit(state);
    const head = `<div class="care-heading">${icon('calendar')}<h2>下次复查</h2><a class="mini-link" href="#/visits">复查计划 ${icon('chevron-right')}</a></div>`;
    if (!visit) return `<section class="card care-visit">${head}<h3>还没定下次复查时间</h3>${button('new-visit','安排复查',{size:'sm',icon:'plus'})}</section>`;
    const days = U.daysBetween(todayKey(), visit.date);
    const prepared = visit.prep || [];
    return `<section class="card care-visit">
      ${head}
      <p class="next-day"><strong>${U.formatDate(visit.date)}</strong><span>${days === 0 ? '今天' : '还有 '+days+' 天'}</span></p>
      <p>${esc(visit.type || '复查')} · ${esc(visit.time || '时间待定')}${visit.hospital?' · '+esc(visit.hospital):''}</p>
      ${prepared.length ? `<div class="readiness">${prepared.slice(0,3).map(p=>`<button type="button" data-action="toggle-prep" data-visit-id="${esc(visit.id)}" data-prep-id="${esc(p.id)}" aria-pressed="${!!p.done}"><i>${icon('check')}</i>${esc(p.text)}</button>`).join('')}</div>` : `<p>${esc(visit.purpose || '')}</p>`}
      <div class="visit-jump"><button type="button" data-action="journey-ics" data-id="${esc(visit.id)}">${icon('download')}导出日历</button>
      <a href="#/summary">就诊摘要 ${icon('arrow-right')}</a></div>
    </section>`;
  }

  function renderMedsWidget() {
    const doses = M.dosesForDate(state, todayKey());
    const label = d => {
      const brand = state.medications.find(m=>m.id===d.medId)?.brand;
      return [brand && brand !== d.medName ? brand : '',d.medName].filter(Boolean).join(' · ');
    };
    const n = doses.filter(d=>d.taken).length;
    const head = `<div class="care-heading">${icon('pill')}<h2>今日用药</h2>${doses.length ? `<time>${n} / ${doses.length} 已记</time>` : ''}<a class="mini-link" href="#/medications">管理 ${icon('chevron-right')}</a></div>`;
    return `<section class="card care-drug">${head}
      ${doses.length ? doses.slice(0,3).map(d=>`<div class="pill-log">
        <div><strong>${esc(label(d))}</strong><span>${esc(d.amount)} · ${esc(d.time || '每日一次')}</span></div>
        <button type="button" data-action="toggle-dose" data-dose-key="${esc(d.key)}" aria-pressed="${d.taken}" aria-label="${d.taken?'取消已服记录':'记录为已服'} ${esc(d.medName)} ${esc(d.time)}">${icon('check')}${d.taken?'已记录':'记已服'}</button>
      </div>`).join('') + `<p>${doses.length>3?'更多用药请到管理页查看。':'服后再打卡，未打卡不代表漏服。'}</p>` :
      `<p>今天没有需要打卡的计划。</p>${button('new-med','添加用药',{size:'sm',icon:'plus'})}`}
    </section>`;
  }

  function buildHrSpark(days) {
    const series = M.dailySeries(state, 'heartRate', days || 7);
    if (series.length < 2) return '';
    const values = series.map((point) => point.value);
    const min = Math.min.apply(null, values);
    const max = Math.max.apply(null, values);
    const range = Math.max(1, max - min);
    return `
      <div class="hr-spark-wrap" aria-hidden="true">
        <div class="hr-spark">
          ${series.map((point) => {
            const height = 28 + ((point.value - min) / range) * 62;
            return `<span class="hr-spark-bar" style="--h:${height}%" title="${esc(pageDateLabel(point.date))} ${point.value} bpm"><i></i></span>`;
          }).join('')}
        </div>
        <div class="hr-spark-labels"><span>${days || 7} 天前</span><span>今天</span></div>
      </div>`;
  }

  function symptomTags(entry, limit) {
    if (!entry) return '';
    const active = SYMPTOMS
      .map((symptom) => ({ symptom, level: Number(entry.symptoms && entry.symptoms[symptom.key]) || 0 }))
      .filter((item) => item.level > 0)
      .sort((a, b) => b.level - a.level);
    if (!active.length) return '<span class="quiet-tag">今天没有记录明显不适</span>';
    const visible = active.slice(0, limit || 3);
    return visible.map((item) => {
      const level = SEVERITY.find((option) => option.level === item.level);
      return `<span class="symptom-tag severity-${item.level}">${esc(item.symptom.short)}<span>${level ? level.label : '轻'}</span></span>`;
    }).join('')
      + (active.length > visible.length ? `<span class="symptom-more">+${active.length - visible.length}</span>` : '');
  }

  function renderDailyWidget() {
    const entry = M.latestDaily(state);
    const isToday = entry && entry.date === todayKey();
    const head = cardHeader('今日状态', '', `<button type="button" class="mini-link as-button" data-action="daily-history">历史与补记 ${icon('chevron-right')}</button>`, 'activity');

    if (!isToday) {
      return `
        <section class="card daily-widget">
          ${head}
          <div class="daily-empty">
            <div class="daily-prompt-icon">${icon('activity')}</div>
            <h3>今天感觉怎么样？</h3>
            <p>可单独记录心率、体重或身体感受。</p>
            ${button('new-daily', '开始今日打卡', { variant: 'primary', size: 'sm', icon: 'plus' })}
          </div>
          <div class="daily-footer-note">${entry ? `上次记录：${esc(relativeDate(entry.date))}` : '还没有每日状态记录'}</div>
        </section>`;
    }

    const feeling = FEELINGS.find((item) => item.key === entry.feeling);
    const activeFlags = (entry.flags || []).length;
    return `
      <section class="card daily-widget">
        ${head}
        <div class="daily-headline">
          <span class="daily-date">${esc(dateWithWeekday(entry.date))}</span>
          ${feeling ? `<span class="feeling-pill">${esc(feeling.name)}</span>` : ''}
          ${activeFlags ? `<span class="flag-pill">${icon('alert')}${activeFlags} 项安全提示</span>` : ''}
        </div>
        <div class="vitals-row">
          <div class="vital">
            <span class="vital-icon">${icon('heart')}</span>
            <div><strong>${entry.heartRate ? entry.heartRate : '—'}<small>${entry.heartRate ? ' bpm' : ''}</small></strong><span>静息心率</span></div>
          </div>
          <div class="vital">
            <span class="vital-icon">${icon('scale')}</span>
            <div><strong>${entry.weight ? entry.weight : '—'}<small>${entry.weight ? ' kg' : ''}</small></strong><span>体重</span></div>
          </div>
          <div class="vital">
            <span class="vital-icon">${icon('moon')}</span>
            <div><strong>${entry.sleepHours || entry.sleepHours === 0 ? entry.sleepHours : '—'}<small>${entry.sleepHours ? ' h' : ''}</small></strong><span>睡眠</span></div>
          </div>
        </div>
        ${buildHrSpark(7)}
        <div class="symptom-row-label">身体感受</div>
        <div class="symptom-tags">${symptomTags(entry, 3)}</div>
        <div class="widget-foot daily-widget-foot">
          <button type="button" class="text-button" data-action="new-daily">更新今日状态 ${icon('arrow-right')}</button>
          <span class="subtle-note">记录不是诊断</span>
        </div>
      </section>`;
  }

  function signalIcon(tone) {
    if (tone === 'danger') return 'alert';
    if (tone === 'watch') return 'info';
    if (tone === 'good') return 'check';
    return 'sparkles';
  }

  function renderInsightsWidget() {
    const signals = M.buildSignals(state, 3);
    const topTone = signals[0] ? signals[0].tone : 'info';
    return `
      <section class="card insights-widget tone-${topTone}">
        ${cardHeader('数据观察', '', `<span class="observation-badge">${icon('sparkles')}自动整理</span>`, null)}
        <div class="signal-list">
          ${signals.map((signal) => `
            <div class="signal-item signal-${signal.tone}">
              <span class="signal-icon">${icon(signalIcon(signal.tone))}</span>
              <div class="signal-copy">
                <strong>${esc(signal.title)}</strong>
                <p>${esc(signal.text)}</p>
                <a href="#/${signal.route}">${esc(signal.action)} ${icon('arrow-right')}</a>
              </div>
            </div>`).join('')}
        </div>
        <div class="insight-disclaimer">${icon('shield')}基于你录入的数据自动整理，不替代医生判断。</div>
      </section>`;
  }

  function renderRecentRecords() {
    const records = M.sortedRecords(state, false).slice(0, 4);
    const total = state.records.length;
    const heading = cardHeader('最近检查', `${total} 次化验记录`, `<a class="mini-link" href="#/records">全部记录 ${icon('arrow-right')}</a>`, 'records');
    if (!records.length) {
      return `
        <section class="card recent-records">
          ${heading}
          ${emptyBlock({
            icon: 'records',
            title: '化验记录会出现在这里',
            text: '下一次拿到甲功化验单时，把数值和参考范围一起记下来。',
            compact: true,
            action: button('new-lab', '添加检查记录', { variant: 'primary', size: 'sm', icon: 'plus' })
          })}
        </section>`;
    }
    return `
      <section class="card recent-records">
        ${heading}
        <div class="lab-table" aria-label="最近检查记录">
          <div class="lab-table-head" aria-hidden="true">
            <span>检查日期</span><span>医院 / 实验室</span><span>TSH</span><span>FT4</span><span>FT3</span><span class="result-column">结果</span><span></span>
          </div>
          ${records.map((record) => {
            const summary = M.corePanelSummary(record);
            const metricLabel = PRIMARY_INDICATORS
              .filter((key) => M.getEntry(record, key))
              .map((key) => `${key} ${U.formatEntry(M.getEntry(record, key), key)}`)
              .join('，');
            const resultLabel = !summary.total ? '无核心指标' : summary.out > 0 ? `${summary.out} 项核心指标偏离参考范围` : summary.uncertain ? '待核对' : '已测核心指标在参考范围内';
            return `
              <button type="button" class="lab-table-row" data-action="open-record" data-id="${esc(record.id)}" aria-label="${esc(`${pageDateLabel(record.date)}，${record.hospital || '未填写医院'}，${metricLabel || '未填核心指标'}，${resultLabel}。打开检查详情`)}">
                <span class="lab-date-cell">
                  <strong>${U.fromDateKey(record.date).getDate()}</strong>
                  <span>${U.fromDateKey(record.date).getMonth() + 1}月 · ${U.weekdayCN(record.date)}</span>
                </span>
                <span class="lab-provider-cell">
                  <strong>${esc(record.hospital || '未填写医院')}</strong>
                  <small>${esc(relativeDate(record.date))}</small>
                </span>
                ${PRIMARY_INDICATORS.map((key) => {
                  const value = M.getEntry(record, key);
                  const status = M.entryStatus(record, key);
                  return `<span class="lab-number-cell metric-${key}">
                    <span class="cell-mobile-label">${key}</span>
                    <span class="cell-number">${esc(U.formatEntry(value, key))}<i class="status-dot tone-${toneForStatus(status)}"></i></span>
                  </span>`;
                }).join('')}
                <span class="lab-result-cell">${coreResultPill(summary)}</span>
                <span class="row-chevron">${icon('chevron-right')}</span>
              </button>`;
          }).join('')}
        </div>
      </section>`;
  }

  /* ------------------------------------------------------------------------
     TRENDS PAGE
     ------------------------------------------------------------------------ */
  function labDelta(key, current, previous) {
    if (!previous) return '<span class="delta-empty">首次记录</span>';
    const delta = M.compareEntries(current, previous, key);
    if (delta === null) return '<span class="delta-empty" title="含检出限、同日检查、医院或参考范围不同，暂不计算差值">不比较</span>';
    return deltaMarkup(key, delta, 0, INDICATORS[key].unit);
  }

  function renderTrends() {
    if (!INDICATORS[trendState.indicator]) trendState.indicator = 'TSH';
    // An antibody-only history should open on an actual result. Respect
    // subsequent explicit choices, including empty time windows and tests.
    if (!trendState.initialized && state.records.length) {
      if (!state.records.some((record) => M.getEntry(record, trendState.indicator))) {
        trendState.indicator = INDICATOR_ORDER.find((candidate) =>
          state.records.some((record) => M.getEntry(record, candidate))) || 'TSH';
      }
      if (!M.seriesFor(state, trendState.indicator, trendState.days).length) trendState.days = 0;
      trendState.initialized = true;
    }
    const key = trendState.indicator;
    const meta = INDICATORS[key];
    const allPoints = M.seriesFor(state, key, 0);
    const points = M.seriesFor(state, key, trendState.days || 0);
    const latestPoint = points[points.length - 1] || null;
    const previousPoint = points.length > 1 ? points[points.length - 2] : null;
    const latestAllRecord = M.latestCoreRecord(state) || M.latestRecord(state);
    const limited = points.some((point) => point.op);
    const mixedRanges = points.some((point) => !M.sameReference(point, latestPoint, key));
    const separated = points.some((point, i) => i && !points[i - 1].op && !point.op && M.compareEntries(point, points[i - 1], key) === null);
    const primaryTabs = PRIMARY_INDICATORS.map((tabKey) => {
      const tabMeta = INDICATORS[tabKey];
      return `<button type="button" class="indicator-tab ${tabKey === key ? 'is-active' : ''}" data-action="set-indicator" data-key="${tabKey}" aria-pressed="${tabKey === key}">
        <span class="indicator-dot" style="--tab-color:${tabMeta.color}"></span>${tabKey}
      </button>`;
    }).join('');
    const extraActive = !PRIMARY_INDICATORS.includes(key)
      ? `<button type="button" class="indicator-tab is-active" data-action="set-indicator" data-key="${key}" aria-pressed="true"><span class="indicator-dot" style="--tab-color:${meta.color}"></span>${key}</button>` : '';
    const moreOptions = INDICATOR_ORDER.filter((optionKey) => !PRIMARY_INDICATORS.includes(optionKey)).map((optionKey) => {
      const n = state.records.filter((record) => M.getEntry(record, optionKey)).length;
      return `<option value="${optionKey}" ${optionKey === key ? 'selected' : ''}>${optionKey} · ${INDICATORS[optionKey].name}（${n} 次）</option>`;
    }).join('');
    const rangeButtons = [
      { days: 90, label: '3 个月' },
      { days: 180, label: '6 个月' },
      { days: 365, label: '1 年' },
      { days: 0, label: '全部' }
    ].map((range) => `<button type="button" class="${trendState.days === range.days ? 'is-active' : ''}" data-action="set-trend-range" data-days="${range.days}" aria-pressed="${trendState.days === range.days}">${range.label}</button>`).join('');

    const changeText = (() => {
      if (!latestPoint) return '<span class="muted">此时段内没有记录</span>';
      if (!previousPoint) return '<span class="muted">时段内首次记录</span>';
      return labDelta(key, latestPoint, previousPoint);
    })();
    const head = pageHead({
      eyebrow: `指标趋势 · ${U.formatDate(todayKey(), { year: true })}`,
      title: '指标趋势',
      subtitle: '每次检查按当时的参考范围标注，治疗目标请与医生确认。',
      actions: button('new-lab', '记录化验', { variant: 'primary', icon: 'plus' })
    });

    const latestPanel = latestAllRecord ? renderLatestPanelCard(latestAllRecord) : `
      <section class="card latest-panel-card">
        ${cardHeader('最近甲功', '', '', 'activity')}
        ${emptyBlock({ icon: 'records', title: '还没有化验数据', text: '完成第一条记录后，这里会显示三项核心指标的位置。', compact: true })}
      </section>`;

    const summaryFacts = renderTrendFacts(points, allPoints, key);

    return `
      <div class="page trends-page">
        ${head}
        <div class="trends-layout">
          <section class="card main-chart-card">
            <div class="chart-topline">
              <div class="chart-title">
                <span class="indicator-swatch" style="--swatch:${meta.color}"></span>
                <div><span class="chart-title-kicker">当前指标</span><h2>${meta.short}<span>${esc(meta.name)}</span></h2></div>
              </div>
              <div class="segmented-control" role="group" aria-label="时间范围">${rangeButtons}</div>
            </div>
            <div class="indicator-toolbar">
              <div class="indicator-tabs" role="group" aria-label="主要指标">${primaryTabs}${extraActive}</div>
              <label class="select-control indicator-select">
                <span class="sr-only">更多指标</span>
                <select id="indicatorSelect" aria-label="选择更多指标">
                  <option value="">更多指标</option>
                  ${moreOptions}
                </select>
                ${icon('chevron-down')}
              </label>
            </div>
            <div class="chart-highlight">
              <span class="chart-highlight-label">最新</span>
              <strong class="chart-highlight-value">${latestPoint ? esc(U.formatEntry(latestPoint, key)) : '—'}<span>${esc(meta.unit)}</span></strong>
              ${latestPoint ? statusPill(latestPoint.status, key) : ''}
              <span class="chart-highlight-meta">${latestPoint ? `记于 ${esc(relativeDate(latestPoint.date))} · ${changeText}` : (allPoints.length ? '所选时间范围内暂无记录，试试更长时间范围' : '等待第一次记录')}</span>
            </div>
            ${points.length
              ? '<div class="chart-canvas main-trend-chart" id="trendMainChart"></div>'
              : `<div class="chart-empty-state">
                  <span class="empty-icon">${icon('trend')}</span>
                  <h3>这个时间范围内还没有记录</h3>
                  <p>换一个时间范围，或记录一次新的化验；趋势会随着记录慢慢出现。</p>
                  ${button('new-lab', '记录化验', { variant: 'secondary', size: 'sm', icon: 'plus' })}
                </div>`}
            ${points.length ? `
              <div class="chart-notes-row">
                <span>${icon('info')}最近参考范围 ${esc(U.formatEntryRange(latestPoint, key))} ${esc(meta.unit)}</span>
                <span>点击数据点可回看化验单</span>
                ${limited || mixedRanges || separated ? `<p class="lab-chart-note">${limited ? '三角形标记报告中的界限，尖端指向实际值所在一侧。' : ''}${mixedRanges ? '参考色带按各次报告分段显示。' : ''}${separated ? '同日检查、医院或范围不同时不连线。' : ''}</p>` : ''}
              </div>` : ''}
            <div class="chart-explainer">
              <span class="chart-explainer-mark">i</span>
              <p>${esc(meta.description)}</p>
            </div>
          </section>
          <aside class="trend-aside">
            ${latestPanel}
            <section class="card trend-facts-card">
              ${cardHeader('这段记录里', '', '', 'sparkles')}
              ${summaryFacts}
              <p class="aside-disclaimer">数据观察只描述记录本身，不能代替诊断或治疗建议。</p>
            </section>
          </aside>
        </div>
        ${renderIndicatorHistory(key, meta)}
      </div>`;
  }

  function renderLatestPanelCard(record) {
    const core = PRIMARY_INDICATORS.filter((key) => M.getEntry(record, key));
    const entries = core.length ? core : INDICATOR_ORDER.filter((key) => M.getEntry(record, key)).slice(0, 3);
    return `
      <section class="card latest-panel-card">
        ${cardHeader(core.length ? '最近甲功' : '最近检查', '', `<button type="button" class="mini-link as-button" data-action="open-record" data-id="${esc(record.id)}">化验单 ${icon('chevron-right')}</button>`, 'activity')}
        <div class="latest-panel-date"><span>${esc(pageDateLabel(record.date))}</span><span>${esc(record.hospital || '未填写医院')}</span></div>
        <div class="panel-rows">
          ${entries.length ? entries.map((key) => {
            const meta = INDICATORS[key];
            const value = M.getValue(record, key);
            const status = M.entryStatus(record, key);
            const ref = M.getReference(record, key);
            return `
              <div class="panel-row">
                <div class="panel-row-top">
                  <span class="panel-name"><strong>${key}</strong><span>${esc(meta.name)}</span></span>
                  <span class="panel-reading">${esc(U.formatEntry(M.getEntry(record, key), key))}<small>${esc(meta.unit)}</small></span>
                </div>
                ${M.getEntry(record, key).op ? '' : rangeTrack(value, ref.low, ref.high, key, ref)}
                <div class="panel-row-bottom">${statusPill(status, key)}<span class="panel-ref">参考 ${esc(U.formatEntryRange(ref, key))}</span></div>
              </div>`;
          }).join('') : `<p class="muted">这次记录没有包含 TSH、FT4 或 FT3。</p>`}
        </div>
        <a class="panel-all-link" href="#/records">查看所有检查记录 ${icon('arrow-right')}</a>
      </section>`;
  }

  function rangeTrack(value, low, high, key, options) {
    const numericValue = Number(value);
    const numericLow = Number(low);
    const numericHigh = Number(high);
    let min = Math.min(numericLow, numericValue);
    let max = Math.max(numericHigh, numericValue);
    if (!Number.isFinite(min) || !Number.isFinite(max)) return '';
    if (max === min) { max += 1; min -= 1; }
    const pad = (max - min) * 0.075;
    min -= pad;
    max += pad;
    const span = max - min;
    const bandLeft = U.clamp(((numericLow - min) / span) * 100, 0, 100);
    const bandWidth = U.clamp(((numericHigh - numericLow) / span) * 100, 1, 100 - bandLeft);
    const pin = U.clamp(((numericValue - min) / span) * 100, 1.5, 98.5);
    const status = M.getStatus(numericValue, numericLow, numericHigh, options);
    return `
      <div class="range-track tone-${toneForStatus(status)}" aria-hidden="true">
        <span class="range-track-base"></span>
        <span class="range-track-normal" style="left:${bandLeft.toFixed(2)}%;width:${bandWidth.toFixed(2)}%"></span>
        <span class="range-pin" style="left:${pin.toFixed(2)}%"></span>
      </div>`;
  }

  function renderTrendFacts(points, allPoints, key) {
    const meta = INDICATORS[key];
    if (!allPoints.length) {
      return `<div class="empty-block empty-block-compact compact-no-icon"><h3>等待第一条记录</h3><p>有了数据之后，这里会帮你整理变化。</p></div>`;
    }
    const inRange = points.filter((point) => point.status === 'in-range').length;
    const first = points[0] || null;
    const last = points[points.length - 1] || null;
    const uncertain = points.filter((point) => point.status === 'unknown').length;
    const periodChange = points.length > 1 && points.slice(1).every((point, i) => M.compareEntries(point, points[i], key) !== null)
      ? M.compareEntries(last, first, key) : null;
    const ref = last || allPoints[allPoints.length - 1];
    return `
      <div class="trend-facts">
        <div class="trend-fact">
          <span>所选时段记录</span><strong>${points.length}<small>次</small></strong>
        </div>
        <div class="trend-fact">
          <span>参考内${uncertain ? `（另 ${uncertain} 次待核对）` : ''}</span><strong>${points.length > uncertain ? `${inRange}<small>/ ${points.length - uncertain} 次</small>` : '—'}</strong>
        </div>
        <div class="trend-fact">
          <span>时段内变化</span>
          <strong class="trend-fact-change">${periodChange === null ? '—' : `${periodChange > 0 ? '↑' : periodChange < 0 ? '↓' : '→'} ${esc(U.formatEntry({ value: Math.abs(periodChange) }, key))}`}<small>${periodChange === null ? '' : esc(meta.unit)}</small></strong>
        </div>
      </div>
      <div class="trend-ref-note"><span>最近参考范围</span><strong>${esc(U.formatEntryRange(ref, key))} ${esc(meta.unit)}</strong></div>`;
  }

  function renderIndicatorHistory(key, meta) {
    const records = M.recordsWithIndicator(state, key);
    if (!records.length) {
      return `<section class="card indicator-history">
        ${cardHeader(`${meta.short} 历史记录`, '', '', 'records')}
        ${emptyBlock({ icon: 'trend', title: '这个指标还没有记录', text: '下次化验后，把这一项一起记下来。', compact: true })}
      </section>`;
    }
    const rows = records;
    return `
      <section class="card indicator-history">
        ${cardHeader(`${meta.short} 历史记录`, `${records.length} 次`, `<a class="mini-link" href="#/records">全部检查 ${icon('arrow-right')}</a>`, 'records')}
        <div class="history-table" aria-label="${esc(meta.name)}历史记录">
          <div class="history-head" aria-hidden="true"><span>检查日期</span><span>结果</span><span>参考范围</span><span>状态</span><span>较上次</span></div>
          ${rows.map((record, index) => {
            const entry = M.getEntry(record, key);
            const status = M.entryStatus(record, key);
            const value = U.formatEntry(entry, key);
            const range = U.formatEntryRange(entry, key);
            return `
              <button type="button" class="history-row" data-action="open-record" data-id="${esc(record.id)}" aria-label="${esc(`${pageDateLabel(record.date)}，${record.hospital || '未填写医院'}，${key} ${value} ${meta.unit}，参考 ${range}，${M.statusCopy(status, key)}。打开检查详情`)}">
                <span class="history-date"><strong>${esc(pageDateLabel(record.date))}</strong><small>${esc(record.hospital || '未填写医院')}</small></span>
                <span class="history-value">${esc(value)}<small>${esc(meta.unit)}</small></span>
                <span class="history-ref">${esc(range)}</span>
                <span>${statusPill(status, key)}</span>
                <span class="history-delta">${labDelta(key, record, records[index + 1])}</span>
              </button>`;
          }).join('')}
        </div>
      </section>`;
  }

  /* ------------------------------------------------------------------------
     RECORDS PAGE
     ------------------------------------------------------------------------ */
  function hasLabDeviation(record) {
    return INDICATOR_ORDER.some((key) =>
      M.getEntry(record, key) && ['high', 'low'].includes(M.entryStatus(record, key)));
  }

  function recordMatches(record) {
    const query = recordFilters.query.trim().toLowerCase();
    if (recordFilters.onlyAbnormal && !hasLabDeviation(record)) return false;
    if (!query) return true;
    const haystack = [
      record.hospital, record.doctor, record.note, record.date,
      ...INDICATOR_ORDER.filter((key) => M.getEntry(record, key)).map((key) =>
        [key, INDICATORS[key].name, M.getValue(record, key), U.formatEntry(M.getEntry(record, key), key)].join(' '))
    ].join(' ').toLowerCase();
    return haystack.includes(query);
  }

  function renderRecords() {
    const all = M.sortedRecords(state, false);
    const abnormalCount = all.filter(hasLabDeviation).length;
    const head = pageHead({
      eyebrow: '检查记录 · 甲功档案',
      title: '检查记录',
      subtitle: '数值和当时的参考范围一起保存，回看时才不会断章取义。',
      actions: button('new-lab', '新增检查', { variant: 'primary', icon: 'plus' })
    });
    return `
      <div class="page records-page">
        ${head}
        <section class="records-toolbar-card">
          <div class="records-toolbar">
            <label class="search-box">
              ${icon('search')}
              <input id="recordSearch" type="search" value="${esc(recordFilters.query)}" placeholder="搜索医院、备注或指标" aria-label="搜索检查记录">
            </label>
            <div class="filter-pills" role="group" aria-label="筛选检查记录">
              <button type="button" class="${!recordFilters.onlyAbnormal ? 'is-active' : ''}" data-action="filter-records" data-mode="all" aria-pressed="${!recordFilters.onlyAbnormal}">全部 <span>${all.length}</span></button>
              <button type="button" class="${recordFilters.onlyAbnormal ? 'is-active' : ''}" data-action="filter-records" data-mode="abnormal" aria-pressed="${recordFilters.onlyAbnormal}">有偏离 <span>${abnormalCount}</span></button>
            </div>
            <span class="record-result-count" id="recordCountText" aria-live="polite">${all.filter(recordMatches).length} 条记录</span>
          </div>
        </section>
        <div id="recordList">${renderRecordList()}</div>
      </div>`;
  }

  function renderRecordList() {
    const all = M.sortedRecords(state, false);
    const filtered = all.filter(recordMatches);
    if (!all.length) {
      return `<section class="card">${emptyBlock({
        icon: 'records',
        title: '还没有检查记录',
        text: '拿到化验单后，把 TSH、FT4、FT3 的数值和参考范围录进来，趋势就会从这里开始。',
        action: button('new-lab', '记录第一次化验', { variant: 'primary', icon: 'plus' })
      })}</section>`;
    }
    if (!filtered.length) {
      return `<section class="card">${emptyBlock({
        icon: 'search',
        title: '没有找到匹配的记录',
        text: '试试换一个关键词，或切回「全部」查看。',
        compact: true
      })}</section>`;
    }
    return `
      <div class="record-list">
        ${filtered.map((record) => renderRecordCard(record)).join('')}
      </div>`;
  }

  function renderRecordCard(record) {
    const summary = M.corePanelSummary(record);
    const entryCount = Object.keys(record.panel || {}).length;
    const allExtras = INDICATOR_ORDER.filter((key) => !PRIMARY_INDICATORS.includes(key) && M.getEntry(record, key));
    const mainEntries = summary.total ? PRIMARY_INDICATORS : allExtras.splice(0, 3);
    const optionalEntries = allExtras.slice(0, 6);
    const note = record.note ? esc(record.note) : '';
    return `
      <button type="button" class="record-card" data-action="open-record" data-id="${esc(record.id)}">
        <span class="record-card-date">
          <span class="record-year">${U.fromDateKey(record.date).getFullYear()}</span>
          <strong>${String(U.fromDateKey(record.date).getMonth() + 1).padStart(2, '0')}.${String(U.fromDateKey(record.date).getDate()).padStart(2, '0')}</strong>
          <span>${U.weekdayCN(record.date)}</span>
        </span>
        <span class="record-card-main">
          <span class="record-card-topline">
            <span class="record-card-hospital">${esc(record.hospital || '未填写医院 / 实验室')}</span>
            <span class="record-relative">${esc(relativeDate(record.date))}</span>
            ${coreResultPill(summary)}
          </span>
          <span class="record-metrics">
            ${mainEntries.map((key) => {
              const has = Boolean(M.getEntry(record, key));
              const status = M.entryStatus(record, key);
              return `<span class="record-metric ${has ? '' : 'is-empty'}">
                <span class="record-metric-label">${key}</span>
                <strong>${esc(U.formatEntry(M.getEntry(record, key), key))}</strong>
                ${has ? `<i class="status-dot tone-${toneForStatus(status)}" title="${esc(M.statusCopy(status, key))}"></i>` : ''}
              </span>`;
            }).join('')}
            <span class="record-extra-count">共 ${entryCount} 项</span>
          </span>
          ${optionalEntries.length ? `<span class="record-extra-row">
            ${optionalEntries.map((key) => {
              const status = M.entryStatus(record, key);
              return `<span class="extra-indicator tone-${toneForStatus(status)}" title="${esc(INDICATORS[key].name)} · ${esc(M.statusCopy(status, key))}">
                <span>${key}</span><strong>${esc(U.formatEntry(M.getEntry(record, key), key))}</strong><i class="status-dot"></i>
              </span>`;
            }).join('')}
            ${allExtras.length > optionalEntries.length ? `<span class="extra-more">+${allExtras.length - optionalEntries.length}</span>` : ''}
          </span>` : ''}
          ${note ? `<span class="record-note">${note}</span>` : ''}
        </span>
        <span class="record-chevron">${icon('chevron-right')}</span>
      </button>`;
  }

  /* ------------------------------------------------------------------------
     MEDICATIONS PAGE
     ------------------------------------------------------------------------ */
  function safetyBanner() {
    return `
      <section class="safety-callout wb-med-alert" aria-label="用药安全提醒">
        <div class="safety-callout-icon">${icon('alert')}</div>
        <div class="safety-callout-copy">
          <h2>服抗甲状腺药期间出现发热、咽痛或口腔溃疡</h2>
          <p>出现任一项就暂停抗甲状腺药，立即就医查血常规和白细胞分类，关注中性粒细胞绝对计数。医生确认安全后再恢复用药。黄疸、尿色明显加深或广泛皮疹也需立即就医。</p>
        </div>
        <a class="safety-callout-link" href="#/learn">查看应对要点 ${icon('arrow-right')}</a>
      </section>`;
  }

  function renderMedications() {
    const doses = M.dosesForDate(state, todayKey());
    const head = pageHead({
      eyebrow: '按医嘱记录',
      title: '用药与安全',
      subtitle: '服药后打卡，复诊时回看每次方案变化和检查结果。',
      actions: button('new-med', '添加药物', { variant: 'primary', icon: 'plus' })
    });
    return `
      <div class="page medications-page">
        ${head}
        ${safetyBanner()}
        <div class="med-page-grid">
          ${renderMedicationSchedule(doses)}
          ${renderAdherenceCard()}
        </div>
        <section class="med-section">
          <div class="section-heading">
            <h2>用药计划</h2>
            ${button('new-med-history', '补记历史', { icon: 'calendar', size: 'sm' })}
          </div>
          ${renderMedicationCards()}
        </section>
        ${renderSafetyMonitor()}
      </div>`;
  }

  function doseDescription(dose) {
    return [dose.medName, dose.amount, dose.time || '每日一次'].filter(Boolean).join(' · ');
  }

  function renderMedicationSchedule(doses) {
    const taken = doses.filter((dose) => dose.taken).length;
    const allDone = doses.length && taken === doses.length;
    return `
      <section class="card schedule-card">
        ${cardHeader('今日服药', `${U.formatMonthDay(todayKey())} · ${U.weekdayCN(todayKey())}`, '', 'clock')}
        ${doses.length ? `
          <div class="schedule-summary">
            <div class="schedule-progress-copy">
              <strong>${taken}<span> / ${doses.length} 次</span></strong>
              <p>${allDone ? '今日已全部打卡' : '今日已打卡'}</p>
            </div>
            <div class="schedule-bar"><span style="width:${Math.round(taken / doses.length * 100)}%"></span></div>
          </div>
          <div class="schedule-list">
            ${doses.map((dose) => `
              <div class="schedule-item ${dose.taken ? 'is-taken' : ''}">
                <button type="button" class="dose-check dose-check-large" data-action="toggle-dose" data-dose-key="${esc(dose.key)}" aria-label="${dose.taken ? '取消打卡' : '记录为已服'} ${esc(doseDescription(dose))}" aria-pressed="${dose.taken}">${icon('check')}</button>
                ${dose.time ? `<time class="schedule-time">${esc(dose.time)}</time>` : '<span class="schedule-time">每日一次</span>'}
                <div class="schedule-med">
                  <strong>${esc(dose.medName)}${dose.amount ? `<span>${esc(dose.amount)}</span>` : ''}</strong>
                  <p>${esc(dose.instruction || dose.category || '按医嘱服用')}</p>
                </div>
                <span class="schedule-state">${dose.taken ? '已打卡' : '未打卡'}</span>
              </div>`).join('')}
          </div>
          <div class="schedule-footnote">${icon('info')} 仅在确认已服药后勾选。再次点击可撤销记录。</div>` : `
          <div class="schedule-empty">
            ${emptyBlock({ icon: 'pill', title: '今天没有打卡任务', text: '历史用药和停药期间不安排打卡。请按现有医嘱服药。', compact: true, action: button('new-med', '添加计划', { variant: 'secondary', size: 'sm', icon: 'plus' }) })}
          </div>`}
      </section>`;
  }

  function renderAdherenceCard() {
    const adh = M.adherence(state, 14);
    const days = M.medLogSeries(state, 14);
    const today = todayKey();
    return `
      <section class="card adherence-card">
        ${cardHeader('打卡日历', '近 14 天', '', 'calendar')}
        <div class="rx-calendar-head">
          <span>${esc(U.formatMonthDay(days[0].date))} 至今天</span>
          <strong>${adh.taken ? `已记录 ${adh.taken} 次` : '尚无打卡记录'}</strong>
        </div>
        <div class="rx-calendar">
          ${days.map((day) => {
            const count = M.dosesForDate(state, day.date).length;
            const label = count ? `已记录 ${day.taken} / ${count} 次` : '没有打卡任务';
            const title = `${U.formatMonthDay(day.date)} · ${label}`;
            const tone = !count ? 'none' : day.taken === count ? 'done' : day.taken ? 'some' : 'open';
            const isToday = today === day.date;
            return `<button type="button" data-action="review-dose-day" data-id="${day.date}" class="rx-dot rx-${tone}" ${isToday ? 'aria-current="date"' : ''} ${count ? '' : 'disabled'} aria-label="${esc(title)}" title="${esc(title)}">
              <span>${isToday ? '今' : Number(day.date.slice(-2))}</span>
              <small>${!count ? '—' : day.taken === count ? icon('check') : `${day.taken}/${count}`}</small>
            </button>`;
          }).join('')}
        </div>
        <p class="adherence-note">${icon('info')} 选择日期可核对或补记。未打卡不代表漏服，横线表示没有打卡任务。</p>
      </section>`;
  }

  function reviewDoseDay(date) {
    if (!U.isValidDateKey(date) || date > todayKey()) return;
    const doses = M.dosesForDate(state, date);
    if (!doses.length) return;
    openModal({
      title: U.formatDate(date) + '的服药记录',
      subtitle: '勾选已实际服用的项目。若记不清，请保留未记录状态。',
      className: 'modal-narrow',
      body: `<form id="rxReview">${doses.map((dose, i) => `
          <label class="checkbox-field rx-review">
            <input type="checkbox" name="rx_${i}" ${dose.taken ? 'checked' : ''}>
            <span class="checkbox-ui">${icon('check')}</span>
            <span>${esc(doseDescription(dose))}</span>
          </label>`).join('')}</form>`,
      footer: `<button type="button" class="btn btn-ghost" data-close-layer>取消</button>
        <button type="submit" class="btn btn-primary" form="rxReview">保存打卡</button>`,
      onMount: (layer) => {
        const form = layer.querySelector('#rxReview');
        form.addEventListener('submit', (event) => {
          event.preventDefault();
          const logs = { ...state.medLogs[date] };
          doses.forEach((dose, i) => {
            const checked = form.elements['rx_' + i].checked;
            if (!checked) delete logs[dose.key];
            else if (!dose.taken) logs[dose.key] = { at: new Date().toISOString(), backfilled: date !== todayKey() };
          });
          if (Object.keys(logs).length) state.medLogs[date] = logs;
          else delete state.medLogs[date];
          finishSave('已更新' + U.formatMonthDay(date) + '的打卡记录。');
        });
      }
    });
  }

  function medicationNameKey(med) {
    return String(med.name || '').normalize('NFKC').toLowerCase().replace(/\s/g, '');
  }

  function latestDoseLog(med) {
    const prefix = med.id + '|';
    return Object.keys(state.medLogs || {}).filter((day) =>
      Object.keys(state.medLogs[day]).some((key) => key.startsWith(prefix))
    ).sort().pop() || '';
  }

  function regimenPeriod(med) {
    const start = med.startDate;
    const end = med.endDate;
    if (!start && !end) return '起止日期未记录';
    if (!start) return U.formatDate(end) + ' 前';
    if (!end) return U.formatDate(start) + (med.active ? ' 起' : ' 起，结束日未记录');
    const days = U.daysBetween(start, end);
    if (!days) return U.formatDate(start) + ' 当天结束';
    if (days === 1) return U.formatDate(start);
    const last = U.dateKey(U.addDays(end, -1));
    return `${U.formatDate(start)} - ${U.formatDate(last, { year: last.slice(0, 4) !== start.slice(0, 4) })}`;
  }

  function renderMedicationCards() {
    const all = state.medications || [];
    if (!all.length) {
      return `<section class="card">${emptyBlock({
        icon: 'pill',
        title: '还没有用药计划',
        text: '可按医生开具的方案添加药物，也可以只补记过去的用药经过。',
        action: button('new-med', '添加第一种药物', { variant: 'primary', icon: 'plus' })
      })}</section>`;
    }
    const today = todayKey();
    const current = M.currentMedications(state);
    const future = all.filter((med) => !med.paused && med.startDate > today && (med.active || med.endDate > med.startDate));
    const visible = new Set([...current, ...future]);
    const history = all.filter((med) => !visible.has(med))
      .sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
    const cardFor = (med) => {
      const isFuture = med.startDate > today;
      const times = (med.schedule || []).map((d) => d.time || '每天一次，时间未指定').join(' / ');
      const details = [med.instruction, med.note].filter(Boolean).join(' · ');
      return `<article class="rx-plan">
        <div class="rx-plan-body">
          <div class="rx-plan-identity">
            <span class="med-status ${isFuture ? 'off' : 'on'}">${isFuture ? '待开始' : '当前医嘱'}</span>
            <h3>${esc(med.name)}${med.brand ? `<small>${esc(med.brand)}</small>` : ''}</h3>
          </div>
          <div class="rx-plan-col">
            <strong>${esc(med.amount || '剂量未记录')}</strong>
            <span>${esc(times || '无打卡任务')}</span>
          </div>
          <div class="rx-plan-col">
            <span>${esc(regimenPeriod(med))}</span>
            ${details ? `<p>${esc(details)}</p>` : ''}
          </div>
        </div>
        <div class="rx-plan-actions">
          ${!isFuture && med.active ? button('adjust-med', '记录调量', { id: med.id, variant: 'secondary', size: 'sm', icon: 'edit' }) : ''}
          <button type="button" class="text-button" data-action="edit-med" data-id="${esc(med.id)}">编辑</button>
          ${!isFuture && med.active ? `<button type="button" class="text-button danger-text" data-action="toggle-med-active" data-id="${esc(med.id)}">登记停用</button>` : ''}
        </div>
      </article>`;
    };
    const rowFor = (med) => {
      const key = medicationNameKey(med);
      const canResume = !med.paused && !all.some((m) => m !== med && medicationNameKey(m) === key &&
        (visible.has(m) || (!m.paused && (m.startDate || '') > (med.startDate || ''))));
      const detail = [med.instruction, med.note].filter(Boolean).join(' · ');
      return `<li class="rx-history-row ${med.paused ? 'is-paused' : ''}">
        <div class="rx-history-when">${esc(regimenPeriod(med))}</div>
        <div class="rx-history-what">
          <strong>${esc(med.name)}</strong>
          <span>${esc(med.paused ? '暂停用药' : med.amount || '剂量未记录')}</span>
          ${detail ? `<p>${esc(detail)}</p>` : ''}
        </div>
        <div class="rx-plan-actions">
          ${canResume ? `<button type="button" class="text-button" data-action="toggle-med-active" data-id="${esc(med.id)}">${med.endDate === today ? '撤销停用' : '登记恢复'}</button>` : ''}
          <button type="button" class="text-button" data-action="edit-med" data-id="${esc(med.id)}" aria-label="编辑 ${esc(med.name+' '+regimenPeriod(med))}">编辑</button>
        </div>
      </li>`;
    };
    return `<div class="card rx-plans">
      ${current.map(cardFor).join('')}
      ${future.sort((a,b) => a.startDate.localeCompare(b.startDate)).map(cardFor).join('')}
      ${!visible.size ? '<p class="rx-off">目前没有在用计划。</p>' : ''}
    </div>${history.length ? `
      <details class="card inactive-meds rx-history" open>
        <summary>用药时间线 <span>${history.length} 段历史</span>${icon('chevron-down')}</summary>
        <ol>${history.map(rowFor).join('')}</ol>
      </details>` : ''}`;
  }

  function renderSafetyMonitor() {
    const safetyKeys = ['WBC', 'ANC', 'ALT', 'AST'];
    const found = safetyKeys.map((key) => {
      const records = M.recordsWithIndicator(state, key);
      const record = records[0];
      return record ? {
        key,
        record,
        entry: M.getEntry(record, key),
        status: M.entryStatus(record, key)
      } : null;
    });
    return `
      <section class="card safety-monitor-card">
        ${cardHeader('用药安全监测', '血常规与肝功能', `<button type="button" class="mini-link as-button" data-action="new-lab">添加结果 ${icon('plus')}</button>`, 'shield')}
        ${found.some(Boolean) ? `
          <div class="safety-metrics">
            ${found.map((item) => item ? `
              <button type="button" class="safety-metric" data-action="open-record" data-id="${esc(item.record.id)}">
                <span class="safety-metric-label">${item.key}<small>${esc(INDICATORS[item.key].name)}</small></span>
                <strong>${esc(U.formatEntry(item.entry, item.key))}<small>${esc(INDICATORS[item.key].unit)}</small></strong>
                <span class="rx-reference">参考范围 ${esc(U.formatEntryRange(item.entry, item.key))}</span>
                <span class="safety-metric-foot">${statusPill(item.status, item.key)}<span>${esc(pageDateLabel(item.record.date))}</span></span>
              </button>` : `
              <div class="safety-metric is-empty">
                <span class="safety-metric-label">${item.key}<small>${esc(INDICATORS[item.key].name)}</small></span>
                <strong>—</strong>
                <span class="safety-metric-foot"><span>暂无近期记录</span></span>
              </div>`).join('')}
          </div>
          <p class="safety-monitor-note">${icon('info')} 这些数值来自你录入的化验单。需要检查哪些项目、多久检查一次，请以医生安排为准。</p>` : `
          <div class="safety-monitor-empty">
            <p>还没有录入血常规或肝功能结果。医生安排相关检查时，可以把结果一并记在这里，复诊时更容易回看。</p>
            ${button('new-lab', '记录检查结果', { variant: 'secondary', size: 'sm', icon: 'plus' })}
          </div>`}
      </section>`;
  }

  /* ------------------------------------------------------------------------
     VISITS PAGE
     ------------------------------------------------------------------------ */
  function renderVisits() {
    const future = M.upcomingVisits(state);
    const visit = future[0] || null;
    const laterVisits = future.slice(1);
    const past = M.pastVisits(state);
    const head = pageHead({
      eyebrow: '复查与就诊 · 提前准备',
      title: '复查与就诊',
      subtitle: '把下一次复查和想问的问题准备好，让有限的就诊时间更从容。',
      actions: button('new-visit', '安排复查', { variant: 'primary', icon: 'calendar' })
    });
    return `
      <div class="page visits-page">
        ${head}
        <div class="visits-layout">
          <div class="visits-main">
            ${visit ? renderUpcomingVisitCard(visit) : `
              <section class="card upcoming-visit-empty">
                ${emptyBlock({
                  icon: 'calendar',
                  title: '还没有安排下一次复查',
                  text: '复查时间通常由医生根据病情和治疗阶段决定。把已经约好的日期记下来，提前准备。',
                  action: button('new-visit', '安排复查', { variant: 'primary', icon: 'plus' })
                })}
              </section>`}
            ${laterVisits.length ? `<section class="future-visits-section">
              <div class="section-heading">
                <div><span class="section-kicker">UPCOMING</span><h2>后续安排</h2></div>
                <span class="section-meta">${laterVisits.length} 项</span>
              </div>
              <div class="future-visits-list">
                ${laterVisits.map(renderFutureVisit).join('')}
              </div>
            </section>` : ''}
            <section class="past-visits-section">
              <div class="section-heading">
                <div><span class="section-kicker">VISIT HISTORY</span><h2>过往就诊</h2></div>
                <span class="section-meta">${past.length} 次</span>
              </div>
              ${past.length ? `<div class="visit-timeline">${past.map(renderPastVisit).join('')}</div>` : `
                <section class="card compact-empty-card">${emptyBlock({ icon: 'calendar', title: '暂无过往就诊记录', text: '记录复诊日期与医生备注，复诊轨迹会更清晰。', compact: true })}</section>`}
            </section>
          </div>
          <aside class="visits-aside">
            <section class="card summary-promo-card">
              <span class="summary-promo-icon">${icon('file')}</span>
              <div class="summary-promo-eyebrow">VISIT SUMMARY</div>
              <h2>把变化整理成一页，带去诊室。</h2>
              <p>自动汇总近期甲功、趋势、用药与身体状态，也可以写下想问医生的问题。</p>
              <ul class="summary-promo-list">
                <li>${icon('check')}最近几次甲功与参考范围</li>
                <li>${icon('check')}当前用药与用药打卡</li>
                <li>${icon('check')}近期心率、体重与症状</li>
              </ul>
              <a class="btn btn-primary btn-block" href="#/summary">${icon('file')}生成就诊摘要</a>
              <span class="summary-promo-note">${icon('lock')}内容仅在本机生成，不会上传</span>
            </section>
            <section class="card visit-tips-card">
              ${cardHeader('复诊前小贴士', '', '', 'info')}
              <ul class="tips-list">
                <li><span>01</span><p><strong>带上原始化验单</strong>不同实验室的参考范围可能不同。</p></li>
                <li><span>02</span><p><strong>整理用药问题</strong>包括漏服、不适或想调整的原因。</p></li>
                <li><span>03</span><p><strong>写下最关心的事</strong>看诊时优先问最重要的两三个问题。</p></li>
              </ul>
            </section>
          </aside>
        </div>
      </div>`;
  }

  function renderUpcomingVisitCard(visit) {
    const days = U.daysBetween(todayKey(), visit.date);
    const date = U.fromDateKey(visit.date);
    const prep = Array.isArray(visit.prep) ? visit.prep : [];
    const done = prep.filter((item) => item.done).length;
    return `
      <section class="card next-visit-detail">
        <div class="upcoming-head">
          <div class="upcoming-date-block">
            <span>${U.englishMonth(visit.date)}</span>
            <strong>${date.getDate()}</strong>
            <small>${U.weekdayCN(visit.date)}${visit.time ? ` · ${esc(visit.time)}` : ''}</small>
          </div>
          <div class="upcoming-copy">
            <span class="upcoming-label">下一次复查 <span class="upcoming-countdown">${days === 0 ? '就是今天' : days === 1 ? '明天' : `还有 ${days} 天`}</span></span>
            <h2>${esc(visit.type || '内分泌科复查')}</h2>
            <p class="upcoming-place">${icon('building')}${esc(visit.hospital || '医院待补充')}${visit.doctor ? `<span class="dot-divider">·</span>${esc(visit.doctor)}` : ''}</p>
            ${visit.location ? `<p class="upcoming-location">${icon('clock')}${esc(visit.location)}</p>` : ''}
          </div>
          <button type="button" class="icon-btn icon-btn-bordered" data-action="edit-visit" data-id="${esc(visit.id)}" aria-label="编辑复查">${icon('edit')}</button>
        </div>
        ${visit.purpose ? `<div class="upcoming-purpose"><span>复查项目</span><strong>${esc(visit.purpose)}</strong></div>` : ''}
        ${prep.length ? `
          <div class="prep-panel">
            <div class="prep-panel-head"><strong>复查准备</strong><span>${done} / ${prep.length} 已完成</span></div>
            <div class="prep-checklist">
              ${prep.map((item) => `
                <button type="button" class="prep-checklist-item ${item.done ? 'is-done' : ''}" data-action="toggle-prep" data-visit-id="${esc(visit.id)}" data-prep-id="${esc(item.id)}" aria-pressed="${Boolean(item.done)}">
                  <span class="prep-check-large">${icon('check')}</span>
                  <span>${esc(item.text)}</span>
                </button>`).join('')}
            </div>
          </div>` : `
          <div class="prep-panel prep-panel-empty"><strong>复查准备</strong><p>可以在编辑复查时添加准备事项。</p></div>`}
        ${visit.notes ? `<div class="visit-note-callout">${icon('info')}<p>${nl2br(visit.notes)}</p></div>` : ''}
        <div class="upcoming-foot">
          ${button('journey-ics', '导出日历', {id:visit.id, icon:'download', size:'sm'})}
          <span class="subtle-note">${icon('shield')}如出现明显不适，请提前联系医生，不必等到预约日。</span>
          <button type="button" class="btn btn-secondary btn-sm" data-action="edit-visit" data-id="${esc(visit.id)}">编辑复查安排</button>
        </div>
      </section>`;
  }

  function renderFutureVisit(visit) {
    const date = U.fromDateKey(visit.date);
    return `
      <article class="future-visit">
        <span class="future-visit-date">
          <span>${U.englishMonth(visit.date)}</span>
          <strong>${date.getDate()}</strong>
        </span>
        <span class="future-visit-copy">
          <strong>${esc(visit.type || '内分泌科复查')}</strong>
          <span>${esc(pageDateLabel(visit.date))}${visit.time ? ` · ${esc(visit.time)}` : ''}${visit.hospital ? ` · ${esc(visit.hospital)}` : ''}</span>
        </span>
        <button type="button" class="icon-btn icon-btn-small" data-action="edit-visit" data-id="${esc(visit.id)}" aria-label="编辑${esc(visit.type || '复查')}">${icon('edit')}</button>
      </article>`;
  }

  function renderPastVisit(visit) {
    const date = U.fromDateKey(visit.date);
    return `
      <article class="past-visit">
        <div class="past-visit-date"><strong>${date.getDate()}</strong><span>${date.getMonth() + 1}月</span><small>${date.getFullYear()}</small></div>
        <div class="past-visit-line"><span></span></div>
        <div class="past-visit-main">
          <div class="past-visit-top">
            <h3>${esc(visit.type || '内分泌科复诊')}</h3>
            <span>${esc(relativeDate(visit.date))}</span>
            <button type="button" class="icon-btn icon-btn-small" data-action="edit-visit" data-id="${esc(visit.id)}" aria-label="编辑这次就诊">${icon('edit')}</button>
          </div>
          <p class="past-visit-place">${esc(visit.hospital || '医院未填写')}${visit.doctor ? ` · ${esc(visit.doctor)}` : ''}${visit.purpose ? ` · ${esc(visit.purpose)}` : ''}</p>
          ${visit.notes ? `<p class="past-visit-note">${esc(visit.notes)}</p>` : ''}
        </div>
      </article>`;
  }

  /* ------------------------------------------------------------------------
     VISIT SUMMARY / PRINT PAGE
     ------------------------------------------------------------------------ */
  function recentCoreLabs() {
    return M.sortedRecords(state, false).filter((item) => M.corePanelSummary(item).total > 0).slice(0, 5).reverse();
  }

  function summaryChartKeys() {
    const available = INDICATOR_ORDER.filter((key) => state.records.some((item) => M.getEntry(item, key)));
    return available.length ? available.slice(0, 3) : PRIMARY_INDICATORS;
  }

  function additionalLabLines() {
    return C.OPTIONAL_GROUPS.flatMap((group) => {
      const items = group.keys.flatMap((key) => {
        const record = M.recordsWithIndicator(state, key)[0];
        if (!record) return [];
        const entry = M.getEntry(record, key);
        const status = M.statusCopy(M.entryStatus(record, key), key);
        return [`${key} ${U.formatEntry(entry, key)} ${entry.unit}（${record.date}，参考 ${U.formatEntryRange(entry, key)}，${status}）`];
      });
      return items.length ? [`${group.title} · ${items.join(' ｜ ')}`] : [];
    });
  }

  function renderSummary() {
    const latest = M.latestCoreRecord(state);
    const recentRecords = recentCoreLabs();
    const extraLabs = additionalLabLines();
    const profile = state.profile || {};
    const age = M.age(profile);
    const activeMeds = M.currentMedications(state);
    const dailySummary = buildDailySummary();
    const latestSafetyRefs = PRIMARY_INDICATORS.map((key) => {
      if (!latest || !M.getEntry(latest, key)) return null;
      const ref = M.getReference(latest, key);
      return `${key} ${U.formatEntryRange(ref, key)} ${INDICATORS[key].unit}`;
    }).filter(Boolean);
    const head = pageHead({
      eyebrow: '就诊沟通材料 · 本机生成',
      title: '就诊摘要',
      subtitle: '汇总甲功、抗体、用药调整和重要病史。打印或复制前，请核对内容。',
      actions: `
        <a class="btn btn-secondary" href="#/visits">${icon('calendar')}返回复查</a>
        <button type="button" class="btn btn-secondary" data-action="edit-summary-questions">${icon('edit')}编辑问题</button>
        <button type="button" class="btn btn-secondary" data-action="copy-summary">${icon('copy')}复制文字</button>
        <button type="button" class="btn btn-primary" data-action="print-summary">${icon('printer')}打印 / 存为 PDF</button>
      `
    });

    return `
      <div class="page summary-page">
        ${head}
        <article class="report-sheet" id="reportSheet">
          <header class="report-header">
            <div class="report-brand">
              <span class="report-brand-mark">${icon('activity')}</span>
              <div><strong>蝶迹</strong><span>THYROID CARE VISIT SUMMARY</span></div>
            </div>
            <div class="report-title"><span>甲亢随访</span><h1>就诊沟通摘要</h1><p>生成于 ${U.formatDate(todayKey(), { year: true })} ${U.weekdayCN(todayKey())}</p></div>
          </header>
          <section class="report-patient">
            <div><span>姓名</span><strong>${esc(profile.name || '________')}</strong></div>
            <div><span>性别 / 年龄</span><strong>${esc(profile.sex || '—')}${age ? ` / ${age} 岁` : ''}</strong></div>
            <div><span>诊断</span><strong>${esc(profile.diagnosis || '未填写')}</strong></div>
            <div><span>确诊时间</span><strong>${profile.diagnosedAt ? esc(U.formatDate(profile.diagnosedAt)) : '未填写'}</strong></div>
            ${profile.hospital || profile.doctor ? `<div class="wide"><span>随访医院 / 医生</span><strong>${esc([profile.hospital,profile.doctor].filter(Boolean).join(' · '))}</strong></div>` : ''}
          </section>

          <section class="report-section">
            <div class="report-section-head"><span class="report-number">01</span><h2>近期甲功</h2><span>最近 ${recentRecords.length} 次记录</span></div>
            ${recentRecords.length ? `
              <table class="report-table">
                <thead><tr><th>检查日期</th>${PRIMARY_INDICATORS.map((key) => `<th>${key}<small>${esc(INDICATORS[key].unit)}</small></th>`).join('')}<th>已测结果</th></tr></thead>
                <tbody>
                  ${recentRecords.map((record) => {
                    const summary = M.corePanelSummary(record);
                    return `<tr>
                      <td>${esc(pageDateLabel(record.date))}<small>${esc(record.hospital || '')}</small></td>
                      ${PRIMARY_INDICATORS.map((key) => {
                        if (!M.getEntry(record, key)) return '<td class="empty-cell">—</td>';
                        const status = M.entryStatus(record, key);
                        const entry = M.getEntry(record, key);
                        const different = !M.sameReference(entry, M.getEntry(latest, key), key);
                        const symbol = status === 'high' ? ' ↑' : status === 'low' ? ' ↓' : status === 'unknown' ? ' ?' : '';
                        return `<td class="report-value tone-${toneForStatus(status)}">${esc(U.formatEntry(entry, key))}${symbol}${different ? `<small>参考 ${esc(U.formatEntryRange(entry, key))}</small>` : ''}</td>`;
                      }).join('')}
                      <td>${summary.uncertain && !summary.out
                        ? '<span class="print-status neutral">待核对</span>'
                        : `<span class="print-status ${summary.out > 0 ? 'watch' : 'good'}">${summary.out > 0 ? `${summary.out} 项偏离` : '参考内'}</span>`}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
              <p class="report-note">最近甲功参考范围 ${esc(latestSafetyRefs.join('；'))}。其余按当次报告标注，↑ 偏高，↓ 偏低，? 无法判断。</p>` : `<p class="report-empty">尚无甲功检查记录（TSH、FT4 或 FT3）。</p>`}
            ${extraLabs.length ? `<div class="report-extra-labs"><strong>其他项目最近结果</strong>${extraLabs.map((line) => `<p>${esc(line)}</p>`).join('')}</div>` : ''}
          </section>

          <section class="report-section">
            <div class="report-section-head"><span class="report-number">02</span><h2>指标趋势</h2><span>三角形表示报告仅给出界限</span></div>
            <div class="report-charts">
              ${summaryChartKeys().map((key) => `
                <div class="report-chart">
                  <div class="report-chart-head"><strong>${key}</strong><span>${esc(INDICATORS[key].name)}</span></div>
                  <div class="report-chart-canvas" data-summary-chart="${key}"></div>
                </div>`).join('')}
            </div>
          </section>

          <div class="report-two-col">
            <section class="report-section">
              <div class="report-section-head"><span class="report-number">03</span><h2>当前用药</h2><span>${activeMeds.length} 种</span></div>
              ${activeMeds.length ? `<div class="report-med-list">${activeMeds.map((med) => `
                <div class="report-med">
                  <div><strong>${esc(med.name)}</strong>${med.brand ? `<span>${esc(med.brand)}</span>` : ''}</div>
                  <p>${esc(med.amount || '剂量以医嘱为准')} · ${(med.schedule || []).map((dose) => esc(dose.time || '每日一次，时间未定')).join(' / ') || '未安排打卡'}</p>
                  ${med.instruction ? `<small>${esc(med.instruction)}</small>` : ''}
                </div>`).join('')}</div>` : '<p class="report-empty">暂无用药记录。</p>'}
            </section>
            <section class="report-section">
              <div class="report-section-head"><span class="report-number">04</span><h2>近期身体状态</h2><span>近 30 天</span></div>
              ${dailySummary.count ? `
                <div class="report-vitals">
                  <div><span>平均静息心率</span><strong>${dailySummary.avgHr ? dailySummary.avgHr + ' <small>bpm</small>' : '—'}</strong></div>
                  <div><span>体重变化</span><strong>${dailySummary.weightChange !== null ? `${dailySummary.weightChange > 0 ? '+' : ''}${dailySummary.weightChange.toFixed(1)} <small>kg</small>` : '—'}</strong></div>
                  <div><span>打卡天数</span><strong>${dailySummary.count} <small>天</small></strong></div>
                </div>
                <p class="report-body-text"><strong>主要感受：</strong>${dailySummary.symptoms.length ? esc(dailySummary.symptoms.join('、')) : '未记录具体症状'}。</p>
                ${dailySummary.flags.length ? `<p class="report-alert">${icon('alert')}近期记录到：${esc([...new Set(dailySummary.flags)].join('、'))}。请向医生说明。</p>` : ''}
              ` : '<p class="report-empty">近 30 天没有每日状态记录。</p>'}
            </section>
          </div>

          ${journey.summary()}
          <section class="report-section report-questions">
            <div class="report-section-head"><span class="report-number">06</span><h2>想和医生讨论的问题</h2><span>由患者填写</span></div>
            ${profile.summaryQuestions ? `<div class="report-question-text">${nl2br(profile.summaryQuestions)}</div>` : `<p class="report-empty">还没有填写。可在上方「编辑问题」中补充。</p>`}
          </section>

          <footer class="report-footer">
            <div>
              <strong>阅读说明</strong>
              <p>据个人记录整理，仅供就诊沟通。数值请核对原始报告，用药以医生处方为准。</p>
            </div>
            <span>蝶迹 · 本机生成</span>
          </footer>
        </article>
      </div>`;
  }

  function buildDailySummary() {
    const cutoff = U.dateKey(U.addDays(todayKey(), -30));
    const entries = (state.daily || []).filter((entry) => entry.date >= cutoff).sort((a, b) => a.date.localeCompare(b.date));
    const hrValues = entries.map((entry) => Number(entry.heartRate)).filter((value) => Number.isFinite(value) && value > 0);
    const weights = entries.map((entry) => Number(entry.weight)).filter((value) => Number.isFinite(value) && value > 0);
    const symptomTotals = {};
    entries.forEach((entry) => {
      SYMPTOMS.forEach((symptom) => {
        const level = Number(entry.symptoms && entry.symptoms[symptom.key]) || 0;
        if (level > 0) symptomTotals[symptom.short] = (symptomTotals[symptom.short] || 0) + level;
      });
    });
    const symptoms = Object.entries(symptomTotals)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([name, score]) => `${name}（累计程度 ${score}）`);
    const flags = entries.flatMap((entry) => (entry.flags || []).map((flagKey) => {
      const flag = FLAGS.find((item) => item.key === flagKey);
      return flag ? flag.name : flagKey;
    }));
    return {
      count: entries.length,
      avgHr: hrValues.length ? Math.round(hrValues.reduce((a, b) => a + b, 0) / hrValues.length) : null,
      weightChange: weights.length >= 2 ? weights[weights.length - 1] - weights[0] : null,
      symptoms,
      flags
    };
  }

  /* ------------------------------------------------------------------------
     LEARN PAGE
     ------------------------------------------------------------------------ */
  const bloodWarning = '服用赛治（甲巯咪唑）或丙硫氧嘧啶等抗甲状腺药期间，若有发热、咽痛或口腔溃疡中的任一项，请暂停该药并立即就医查血常规和白细胞分类，关注中性粒细胞绝对计数。医生确认安全后再恢复用药。';
  const liverWarning = '服用抗甲状腺药时若出现眼白或皮肤发黄、尿色明显加深，请暂停该药并立即就医检查肝功能。医生确认安全后再恢复用药。';
  const emergencyWarning = '胸痛、呼吸困难、晕厥、意识异常或高热伴心跳很快，请立即拨打 120。';

  function renderLearn() {
    const guidelines = 'https://qr.csupress.com.cn/uploadFiles/101/8024/pdf/3-5-1.pdf';
    const articles = [
      {
        category: '读懂检查', title: '甲功先看哪几项？为什么 TSH 还很低？',
        lead: '分清游离激素、总量指标和促甲状腺激素。',
        content: [
          'FT4 是游离甲状腺素，FT3 是游离三碘甲状腺原氨酸。两者升高且促甲状腺激素（TSH）降低，提示甲状腺激素过多，需结合病因判断。',
          '治疗早期，FT4 可能已经正常而 T3 仍偏高。TSH 也可能延迟数月才回升。复诊时带上整份化验单和用药变动记录，不能单凭 TSH 自行加药。',
          '总 T3、总 T4 包含与蛋白结合的部分。只测了总量时，请分别记在 TT3、TT4 下，不能当成 FT3、FT4。'
        ],
        source: ['Graves 病用药监测综述（2022）', 'https://pmc.ncbi.nlm.nih.gov/articles/PMC9174594/']
      },
      {
        category: '读懂检查', title: 'TRAb、TPOAb、TgAb 一起升高就是桥本吗？',
        lead: '三种抗体可以同时出现，判断甲亢病因时作用不同。',
        content: [
          'TRAb 是促甲状腺激素受体抗体。甲状腺激素过多且 TRAb 阳性时，支持 Graves 病。医生也会结合它评估疗程和停药后的复发风险。',
          '甲状腺过氧化物酶抗体（TPOAb）和甲状腺球蛋白抗体（TgAb）在桥本甲状腺炎中常见，Graves 病患者也可能明显升高。仅凭抗体或一次服药期间的甲减，无法确认两病共存。',
          '抗体数值不能换算成药量。判断当前甲功要结合 FT3、FT4、TSH 和症状，抗体复查尽量选择相同实验室和方法。'
        ],
        source: ['中国甲亢诊治指南（2022）· 抗体', guidelines + '#page=8']
      },
      {
        category: '读懂检查', title: '不同医院的结果，怎样比较？',
        lead: '先核对名称、单位、参考范围及检测限。',
        content: [
          '每份单据都用当次的参考范围。方法和仪器不同，尤其是抗体结果，不能简单按两次数字的差值判断病情变化。',
          '报告写“小于”或“大于”，表示只知道界限。请保留原始符号。若检测单位与录入单位不同，请先请检验科或医生确认，不能直接照抄数值。',
          '出现与身体感受或以往趋势很不一致的结果时，带上补充剂和药物清单。高剂量生物素等可能干扰化验，是否需要处理由医生决定。'
        ],
        source: ['中国甲亢诊治指南（2022）· 检测方法', guidelines + '#page=8']
      },
      {
        category: '用药安全', title: '吃赛治时发热、咽痛或口腔溃疡怎么办？',
        lead: '只出现一项也要处理，不要等下次预约。',
        content: [
          bloodWarning,
          '这些症状可能是粒细胞缺乏的早期表现。即使之前血常规正常或现在服药量很小，也不能靠上次结果排除。到院时主动说明正在使用抗甲状腺药。',
          '白细胞总数（WBC）与中性粒细胞绝对计数（ANC）不是同一个数值。请带上含白细胞分类的报告，请医生判断。'
        ],
        source: ['中国甲亢诊治指南（2022）· 推荐 5-7', guidelines + '#page=14']
      },
      {
        category: '用药安全', title: '黄疸、深色尿或皮疹要怎么处理？',
        lead: '留意肝损伤和严重过敏信号。',
        content: [
          liverWarning,
          '肝功能报告中的 ALT、AST 是转氨酶。就医时还需结合胆红素和其他检查判断，不能靠一项指标排除药物性肝损伤。',
          '新发皮疹或荨麻疹应尽快联系医生。若皮疹快速扩散或起疱，应立即就医。唇舌或咽喉突然肿胀、喘不过气，立即拨 120。'
        ],
        source: ['美国甲状腺学会 · 甲亢诊治指南（2016）', 'https://journals.sagepub.com/doi/10.1089/thy.2016.0229']
      },
      {
        category: '饮食与生活', title: '甲亢可以用加碘盐吗？',
        lead: '甲亢未控制、病情稳定和准备怀孕时，建议会有差别。',
        content: [
          '甲亢未控制时，应限制碘摄入。做饭可选未加碘盐，避免海带、紫菜、海苔等高碘食物和含碘补充剂。',
          '甲功稳定后与医生评估能否恢复适量加碘盐，不要自行长期严格限碘。备孕、孕期、哺乳期及放射性碘治疗前，需单独讨论碘摄入。',
          '增强 CT 或血管造影前告诉医生甲亢病史及近期甲功，由医疗团队评估含碘造影剂的使用。'
        ],
        source: ['中国居民补碘指南 · 甲状腺疾病', 'https://www.nhc.gov.cn/jkj/c100062/201805/ebb35db6741d4cada8636bc3f3f0620b/files/1733137762061_71700.pdf#page=22']
      },
      {
        category: '饮食与生活', title: '心慌缓解后，还要观察什么？',
        lead: '用静息心率、睡眠、体重和症状补充化验记录。',
        content: [
          '尽量在相似的时段和条件下记录。心慌、怕热多汗、手抖或乏力时，记下什么时候开始、持续多久、是否影响活动。',
          '因为控制心率的药物也能减轻心慌，感觉好转不能代替甲功复查。静息时仍持续心跳很快或明显不规则，请及时就医。',
          emergencyWarning
        ],
        source: ['美国甲状腺学会 · 甲亢症状与治疗', 'https://www.thyroid.org/hyperthyroidism/']
      },
      {
        category: '就医与复查', title: '眼干、复视或视力变化，什么时候看眼科？',
        lead: '出现视力下降、颜色变淡或视野缺损时要立即就医。',
        content: [
          'Graves 眼病可表现为干涩、眼胀、眼睑肿或眼球突出。避免吸烟和二手烟。干涩时可请医生推荐人工泪液。',
          '新出现的复视、眼痛或眼睛闭不拢需尽快看眼科。若视力下降、颜色看起来变暗或变淡、视野缺损，立即到眼科急诊，别等下次甲功复查。'
        ],
        source: ['美国甲状腺学会 · 甲状腺眼病', 'https://www.thyroid.org/thyroid-eye-disease/']
      },
      {
        category: '就医与复查', title: '备孕或发现怀孕，要联系哪位医生？',
        lead: '尽早联系内分泌科和产科说明治疗方案。',
        content: [
          '计划怀孕时，先和内分泌科医生讨论甲功是否稳定、现用药是否合适，以及何时复查。孕期的治疗目标和药物选择会随孕周变化。',
          '如果正在服用甲巯咪唑或丙硫氧嘧啶，怀疑或确认怀孕时立即联系医疗团队。带上药名、每日剂量和最近一次甲功，不要因怀孕自行停药或换药。'
        ],
        source: ['美国甲状腺学会 · 孕期甲亢', 'https://www.thyroid.org/hyperthyroidism-in-pregnancy/']
      },
      {
        category: '就医与复查', title: '调药后复诊，怎样说清楚这段时间的变化？',
        lead: '把抽血前的实际用量和新的医嘱分开记。',
        content: [
          '列出每次调量、暂停和恢复的日期，注明每片多少毫克、每天实际服用多少。抽血当天若刚换方案，请告诉医生抽血前用的是哪个方案。',
          '带上化验原单、既往检查和药盒。复查项目若仅有抗体，向医生确认是否也需要甲功。需要查血常规或肝功能的时间由医生结合用药和症状安排。',
          '离开诊室前，确认下一阶段用药方式、复查项目和日期，以及哪些情况要提前联系医生。'
        ],
        source: ['中国甲亢诊治指南（2022）· 药物随访', guidelines + '#page=12']
      }
    ];
    const categories = ['全部', ...new Set(articles.map((article) => article.category))];
    const head = pageHead({
      eyebrow: '甲亢与日常照护',
      title: '健康知识',
      subtitle: '了解检查、用药和复查。具体治疗请以接诊医生的意见为准。',
      actions: `<a class="btn btn-secondary" href="#/summary">${icon('file')}就诊摘要</a><a class="btn btn-primary" href="#/visits">${icon('calendar')}复查计划</a>`
    });
    return `
      <div class="page learn-page wb-learn">
        ${head}
        <section class="wb-alert-panel" aria-labelledby="wbUrgent">
          <h2 id="wbUrgent">${icon('alert')} 需要立即处理的情况</h2>
          <p class="wb-emergency">${emergencyWarning}</p>
          <div class="wb-alert-grid">
            <div><h3>发热、咽痛或口腔溃疡</h3><p>${bloodWarning}</p></div>
            <div><h3>黄疸或深色尿</h3><p>${liverWarning}</p></div>
            <div><h3>视力或视野变化</h3><p>视力下降、看颜色变淡或视野缺损，请立即到眼科急诊。新出现复视或眼痛也要尽快看眼科。</p></div>
          </div>
        </section>
        <section class="wb-questions" aria-labelledby="wbTopicHeading">
          <div class="wb-query">
            <h2 id="wbTopicHeading">常见问题 <span class="knowledge-count" role="status" aria-live="polite">共 ${articles.length} 条</span></h2>
            <label class="wb-search">${icon('search')}<input id="wbSearch" type="search" autocomplete="off" aria-label="搜索健康知识" placeholder="搜索抗体、碘盐、咽痛等" maxlength="80"></label>
          </div>
          <div class="wb-filters" role="group" aria-label="知识分类">
            ${categories.map((label, i) => `<button type="button" data-action="filter-knowledge" data-category="${esc(label)}" aria-pressed="${i === 0}">${esc(label)}</button>`).join('')}
          </div>
          <div class="wb-articles">${articles.map(knowledgeCard).join('')}</div>
          <div class="wb-empty" hidden>没有匹配的问题。<button type="button" class="text-button" data-action="clear-knowledge">清除筛选</button></div>
        </section>
        <footer class="wb-refs">
          <p>正文可离线阅读。打开参考资料会访问外部网站。</p>
          <a href="https://www.nhc.gov.cn/xcs/c100122/202405/f251e896a50a49ff8c632b4b3da93126/files/1734001844015_12363.pdf#page=50" target="_blank" rel="noopener noreferrer">国家卫健委 · 急救电话 120</a>
          <a href="https://www.nhs.uk/conditions/anaphylaxis/" target="_blank" rel="noopener noreferrer">NHS · 严重过敏</a>
          <a href="https://www.nhs.uk/conditions/overactive-thyroid-hyperthyroidism/complications/" target="_blank" rel="noopener noreferrer">NHS · 甲亢危象</a>
          <a href="https://www.yantai.gov.cn/art/2025/11/6/art_95927_3297199.html" target="_blank" rel="noopener noreferrer">烟台市政府 · 甲状腺疾病与碘盐</a>
        </footer>
      </div>`;
  }

  function knowledgeCard(article) {
    return `
      <details class="knowledge-card" data-topic="${esc(article.category)}">
        <summary>
          <span class="wb-topic">${esc(article.category)}</span>
          <span class="wb-question-copy"><strong>${esc(article.title)}</strong><span>${esc(article.lead)}</span></span>
          ${icon('chevron-down')}
        </summary>
        <div class="knowledge-body">
          ${article.content.map((paragraph) => `<p>${esc(paragraph)}</p>`).join('')}
          <a href="${esc(article.source[1])}" target="_blank" rel="noopener noreferrer">${icon('book')}${esc(article.source[0])}<span class="sr-only">在新窗口打开</span></a>
        </div>
      </details>`;
  }

  function updateKnowledge(category, reset) {
    const root = document.querySelector('.wb-learn');
    if (!root) return;
    const input = root.querySelector('#wbSearch');
    if (reset) input.value = '';
    const topic = category || root.querySelector('.wb-filters [aria-pressed="true"]').dataset.category;
    root.querySelectorAll('.wb-filters button').forEach((item) => {
      item.setAttribute('aria-pressed', String(item.dataset.category === topic));
    });
    const normalize = (text) => text.toLowerCase().replace(/[\s-]+/g, '');
    const query = normalize(input.value);
    let count = 0;
    root.querySelectorAll('.knowledge-card').forEach((card) => {
      card.hidden = (topic !== '全部' && card.dataset.topic !== topic) || !normalize(card.textContent).includes(query);
      if (!card.hidden) count++;
    });
    root.querySelector('.knowledge-count').textContent = `共 ${count} 条`;
    root.querySelector('.wb-empty').hidden = count !== 0;
    if (reset) input.focus();
  }

  /* ------------------------------------------------------------------------
     SETTINGS PAGE
     ------------------------------------------------------------------------ */
  function renderSettings() {
    const profile = state.profile || {};
    const counts = {
      records: (state.records || []).length,
      daily: (state.daily || []).length,
      meds: (state.medications || []).length,
      visits: (state.visits || []).length
    };
    const bytes = U.estimateBytes(state);
    const sizeText = bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const recoveryAvailable = Boolean(JK.data.getRecoveryRaw());
    const head = pageHead({
      eyebrow: '个人与设置 · 数据属于你',
      title: '个人与设置',
      subtitle: '管理档案、参考范围与本地数据。蝶迹没有账号系统，也不会把记录上传到云端。',
      actions: ''
    });
    return `
      <div class="page settings-page">
        ${head}
        ${embeddedProfile ? `<section class="personal-note"><strong>个人离线版</strong><p>此 HTML 含建档时的健康资料。后续修改仅保存在当前浏览器，无法写回原文件。请定期导出 JSON，换设备或清理缓存前先备份。清空本机记录不会删除文件内原始资料。</p>${button('export-json','导出最新备份',{icon:'download',size:'sm'})}</section>` : ''}
        ${home || pages ? '<div id="home-settings"></div>' : ''}
        <div class="settings-layout">
          <div class="settings-main">
            <section class="card settings-card">
              ${cardHeader('个人与诊断', '用于就诊摘要与趋势说明', '', 'user')}
              <form id="profileForm" class="settings-form" novalidate>
                <div class="form-grid two-col">
                  <label class="field"><span>怎么称呼你</span><input type="text" name="profileName" maxlength="24" value="${esc(profile.name)}" placeholder="例如：林岚" autocomplete="nickname"></label>
                  <label class="field"><span>性别</span><select name="profileSex"><option value="">请选择</option>${['女', '男', '其他 / 不愿透露'].map((sex) => `<option value="${sex}" ${profile.sex === sex ? 'selected' : ''}>${sex}</option>`).join('')}</select></label>
                  <label class="field"><span>出生年份</span><input type="number" name="profileBirthYear" min="1900" max="${new Date().getFullYear()}" value="${esc(profile.birthYear)}" placeholder="例如：1994"></label>
                  <label class="field"><span>确诊时间</span><input type="date" name="profileDiagnosedAt" value="${esc(profile.diagnosedAt)}" max="${todayKey()}"></label>
                  <label class="field full"><span>诊断</span><input type="text" name="profileDiagnosis" maxlength="80" value="${esc(profile.diagnosis)}" placeholder="例如：Graves 病" list="diagnosisOptions"><datalist id="diagnosisOptions"><option value="Graves 病"><option value="毒性多结节性甲状腺肿"><option value="甲状腺自主高功能腺瘤"><option value="其他 / 未明确"></datalist></label>
                  <label class="field"><span>随访医院</span><input type="text" name="profileHospital" maxlength="60" value="${esc(profile.hospital)}" placeholder="例如：市第一人民医院"></label>
                  <label class="field"><span>随访医生</span><input type="text" name="profileDoctor" maxlength="40" value="${esc(profile.doctor)}" placeholder="例如：陈知远 医生"></label>
                </div>
                <div class="form-actions"><span class="form-hint">这些信息只用于应用内展示和就诊摘要。</span><button type="submit" class="btn btn-primary">${icon('check')}保存档案</button></div>
              </form>
            </section>

            <section class="card settings-card">
              ${cardHeader('参考范围默认值', '常见成人示例值 · 仅影响之后新增的化验记录', '', 'settings')}
              <form id="rangesForm" class="ranges-form" novalidate>
                <div class="range-form-grid">
                  ${INDICATOR_ORDER.map((key) => {
                    const meta = INDICATORS[key];
                    const kindText = indicatorKindText(key);
                    const range = state.settings.ranges[key] || { low: meta.low, high: meta.high };
                    return `<div class="range-form-item">
                      <div class="range-form-label"><strong>${key}</strong><span>${esc(meta.name)}</span><small>${esc(meta.unit)}${kindText ? ` · ${kindText}` : ''}</small></div>
                      <div class="range-form-inputs">
                        <label><span>下限</span><input type="text" inputmode="decimal" name="range_${key}_low" value="${esc(range.low)}"></label>
                        <span class="range-dash">–</span>
                        <label><span>上限</span><input type="text" inputmode="decimal" name="range_${key}_high" value="${esc(range.high)}"></label>
                      </div>
                    </div>`;
                  }).join('')}
                </div>
                <div class="range-notice">${icon('info')} 这些是常见成人化学发光平台的示例参考区间，不是统一的“正常值”。请优先使用化验单上的数值。TT4、TT3 是总量指标，数值范围通常明显宽于 FT4、FT3，不能直接比较；抗体项目的上限是阳性判断阈值，不同检测系统差异很大。妊娠、儿童等特殊人群需使用对应的参考区间。修改默认值不会改动已保存的检查记录。</div>
                <div class="form-actions">
                  <button type="button" class="btn btn-ghost" data-action="reset-ranges">${icon('refresh')}恢复示例默认值</button>
                  <button type="submit" class="btn btn-primary">${icon('check')}保存参考范围</button>
                </div>
              </form>
            </section>

            <section class="card settings-card data-card">
              ${cardHeader('数据与备份', home ? '导出此设备上的最新记录' : '所有数据保存在当前浏览器', '', 'file')}
              <div class="data-stats">
                <div><strong>${counts.records}</strong><span>检查记录</span></div>
                <div><strong>${counts.daily}</strong><span>状态打卡</span></div>
                <div><strong>${counts.meds}</strong><span>用药记录</span></div>
                <div><strong>${sizeText}</strong><span>本地占用</span></div>
              </div>
              <div class="data-actions">
                <button type="button" class="data-action" data-action="export-json">${icon('download')}<span class="data-action-copy"><strong>导出完整备份</strong><span>包含所有记录与档案的 JSON 文件</span></span>${icon('chevron-right')}</button>
                <button type="button" class="data-action" data-action="export-csv">${icon('file')}<span class="data-action-copy"><strong>导出化验 CSV</strong><span>适合在 Excel 中查看的指标明细</span></span>${icon('chevron-right')}</button>
                <button type="button" class="data-action" data-action="import-json">${icon('upload')}<span class="data-action-copy"><strong>从备份导入</strong><span>用之前的 JSON 备份覆盖当前数据</span></span>${icon('chevron-right')}</button>
                ${lastImport ? `<button type="button" class="data-action" data-action="undo-import">${icon('refresh')}<span class="data-action-copy"><strong>撤回上次导入</strong><span>仅在本次页面打开期间可用，恢复导入前的全部记录</span></span>${icon('chevron-right')}</button>` : ''}
                <input type="file" id="importFile" accept=".json,application/json" hidden>
              </div>
              ${recoveryAvailable ? `<div class="data-recovery">
                <span class="data-recovery-icon">${icon('alert')}</span>
                <div><strong>发现一份无法读取的本地数据副本</strong><p>应用当前使用临时数据。原始内容仍保留在本机，可先下载留档。</p></div>
                <button type="button" class="btn btn-ghost btn-sm" data-action="export-recovery">下载恢复副本</button>
              </div>` : ''}
              ${home ? '<p class="field-hint">同步期间仅可导出。切换主档请先备份并断开同步，避免误覆盖其他设备。</p>' : `<div class="data-danger">
                <div>
                  <h3>数据管理</h3>
                  <p>${embeddedProfile ? '可恢复文件内的首次档案。清空仅作用于当前浏览器，HTML 内的原始资料会保留。' : '可以重新载入演示数据，或清空本机上的全部记录。'}操作前请先导出备份。</p>
                </div>
                <div class="danger-actions">
                  ${embeddedProfile ? button('reset-local','恢复首次档案',{variant:'ghost',size:'sm',icon:'refresh'}) : button('load-demo','载入演示数据',{variant:'ghost',size:'sm',icon:'refresh'})}
                  <button type="button" class="btn btn-danger-ghost btn-sm" data-action="clear-all">${icon('trash')}清空浏览器记录</button>
                </div>
              </div>`}
            </section>
          </div>
          <aside class="settings-aside">
            <section class="card privacy-panel">
              <span class="privacy-panel-icon">${icon('lock')}</span>
              <h2>只属于你的记录</h2>
              <p>${home?'档案保存在本机浏览器和配对的家庭电脑。仅在可信家庭网络同步。请勿使用共享设备。':'蝶迹把数据保存在浏览器 localStorage 中，没有账号、没有服务器同步，也不会上传任何健康信息。'}</p>
              <ul>
                <li>${icon('check')}${home?'无外部云端同步':'不上传、不追踪、不投放广告'}</li>
                <li>${icon('check')}不需要手机号或实名认证</li>
                <li>${icon('check')}可随时导出完整备份</li>
              </ul>
              <p class="privacy-warning">清理浏览器数据、使用无痕模式或更换设备，都可能导致记录丢失。请定期下载备份。</p>
              <div class="storage-pill ${storageOK ? 'ok' : 'warn'}"><span></span>${storageOK ? '本地存储可用' : '本地存储受限'}</div>
              <p class="install-hint">${icon('smartphone')} 在手机浏览器中打开后，可尝试“添加到主屏幕”，方便下次直接访问。</p>
            </section>
            <section class="card about-panel">
              <div class="about-brand"><span class="footer-mark">${icon('activity')}</span><div><strong>蝶迹</strong><span>THYROID CARE</span></div></div>
              <p>一个安静、清楚、尊重隐私的甲亢记录工具。</p>
              <div class="about-row"><span>版本</span><strong>${pages ? '2.1.0 · 家庭同步可选' : '2.0.0 · 本地优先'}</strong></div>
              <div class="about-row"><span>数据位置</span><strong>当前浏览器</strong></div>
              <div class="about-row"><span>医疗内容</span><strong>患者教育参考</strong></div>
              <p class="about-disclaimer">本应用不提供诊断、处方或治疗调整建议，不能替代专业医疗照护。如出现紧急症状，请及时就医。</p>
            </section>
          </aside>
        </div>
      </div>`;
  }

  /* ------------------------------------------------------------------------
     ROUTER + PAGE CHART MOUNTING
     ------------------------------------------------------------------------ */
  const renderers = {
    overview: renderOverview,
    journey: journey.render,
    trends: renderTrends,
    records: renderRecords,
    medications: renderMedications,
    visits: renderVisits,
    learn: renderLearn,
    settings: renderSettings,
    summary: renderSummary
  };

  function getRouteId() {
    const raw = (window.location.hash || '').replace(/^#\/?/, '').split('?')[0];
    return Object.hasOwn(renderers, raw) ? raw : 'overview';
  }

  function renderRoute(options) {
    const opts = options || {};
    const nextRoute = getRouteId();
    const routeChanged = nextRoute !== currentRoute;
    if (routeChanged && modalStack.length) closeAllModals();
    cleanupCharts();
    chartAnimationDisabled = opts.animateCharts === false;
    currentRoute = nextRoute;
    renderedDay = todayKey();
    const renderer = renderers[currentRoute] || renderOverview;
    appEl.innerHTML = renderer();
    if (!opts.silent) {
      const pageNode = appEl.querySelector('.page');
      if (pageNode) pageNode.classList.add('page-enter');
    }
    updateChrome();
    (home || pages)?.render();
    if (!opts.preserveScroll) window.scrollTo({ top: 0, behavior: 'auto' });
    if (routeChanged && !opts.initial) appEl.focus({ preventScroll: true });
    const serial = ++renderSerial;
    requestAnimationFrame(() => { if (renderSerial === serial) mountPageCharts(currentRoute); });
  }

  function mountPageCharts(route) {
    if (route === 'overview') {
      const chartEl = document.getElementById('heroTrendChart');
      const latest = M.latestRecord(state);
      if (!chartEl || !latest) return;
      const key = chartEl.getAttribute('data-indicator') || 'TSH';
      const points = M.seriesFor(state, key, 0).slice(-10);
      if (!points.length) return;
      const latestPoint = points[points.length - 1];
      const ref = { low: latestPoint.low, high: latestPoint.high };
      mountChart(chartEl, {
        points,
        indicator: key,
        compact: false,
        height: window.innerWidth < 640 ? 199 : 228,
        showReference: true,
        showXAxis: true,
        showYAxis: true,
        reference: ref,
        animate: !chartAnimationDisabled,
        onSelect: (point) => openRecordDetails(point.recordId)
      });
    }
    if (route === 'trends') {
      const chartEl = document.getElementById('trendMainChart');
      if (!chartEl) return;
      const key = trendState.indicator;
      const points = M.seriesFor(state, key, trendState.days || 0);
      if (!points.length) return;
      const latestPoint = points[points.length - 1];
      mountChart(chartEl, {
        points,
        indicator: key,
        compact: false,
        height: chartHeight(true),
        showReference: true,
        showXAxis: true,
        showYAxis: true,
        reference: { low: latestPoint.low, high: latestPoint.high },
        emptyText: '这个时间范围内还没有记录',
        animate: !chartAnimationDisabled,
        onSelect: (point) => openRecordDetails(point.recordId)
      });
    }
    if (route === 'summary') {
      summaryChartKeys().forEach((key) => {
        const chartEl = document.querySelector(`[data-summary-chart="${key}"]`);
        if (!chartEl) return;
        const points = M.seriesFor(state, key, 0);
        if (!points.length) {
          chartEl.innerHTML = '<span class="summary-chart-empty">暂无足够数据</span>';
          return;
        }
        const latestPoint = points[points.length - 1];
        mountChart(chartEl, {
          points,
          indicator: key,
          compact: true,
          height: 150,
          showReference: true,
          showXAxis: true,
          showYAxis: false,
          reference: { low: latestPoint.low, high: latestPoint.high },
          animate: !chartAnimationDisabled
        });
      });
    }
  }

  /* ------------------------------------------------------------------------
     Modal infrastructure
     ------------------------------------------------------------------------ */
  let modalIdCounter = 0;

  function openModal(config) {
    const opts = config || {};
    const titleId = `modalTitle${++modalIdCounter}`;
    const layer = document.createElement('div');
    layer.className = `modal-layer${opts.className ? ' ' + opts.className : ''}`;
    layer.innerHTML = `
      <div class="modal-backdrop" data-close-layer></div>
      <section class="modal-sheet ${opts.sheetClass || ''}" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
        <header class="modal-head">
          <div>
            ${opts.eyebrow ? `<span class="modal-eyebrow">${esc(opts.eyebrow)}</span>` : ''}
            <h2 id="${titleId}">${opts.title || ''}</h2>
            ${opts.subtitle ? `<p>${opts.subtitle}</p>` : ''}
          </div>
          <button type="button" class="icon-btn modal-close" data-close-layer aria-label="关闭">${icon('close')}</button>
        </header>
        <div class="modal-body">${opts.body || ''}</div>
        ${opts.footer ? `<footer class="modal-foot">${opts.footer}</footer>` : ''}
      </section>`;
    modalRoot.appendChild(layer);
    const restoreFocus = document.activeElement;
    const record = { layer, onClose: opts.onClose, restoreFocus };
    modalStack.push(record);
    document.body.classList.add('modal-open');
    const appShell = document.querySelector('.app-shell');
    const mobileNav = document.querySelector('.mobile-nav');
    if (appShell) appShell.setAttribute('inert', '');
    if (mobileNav) mobileNav.setAttribute('inert', '');
    requestAnimationFrame(() => {
      if (!layer.isConnected || layer.classList.contains('is-closing')) return;
      layer.classList.add('is-open');
      if (layer.contains(document.activeElement)) return;
      const focusTarget = opts.initialFocus
        ? layer.querySelector(opts.initialFocus)
        : layer.querySelector('input:not([type="hidden"]), select, textarea, button:not([data-close-layer])')
          || layer.querySelector('.modal-close');
      if (focusTarget) {
        try { focusTarget.focus({ preventScroll: true }); } catch (error) { focusTarget.focus(); }
      }
    });
    layer.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-layer]')) closeModal(layer);
    });
    if (typeof opts.onMount === 'function') opts.onMount(layer);
    return layer;
  }

  function closeModal(layer) {
    const target = layer || (modalStack.length ? modalStack[modalStack.length - 1].layer : null);
    if (!target) return;
    const index = modalStack.findIndex((item) => item.layer === target);
    if (index === -1) return;
    const record = modalStack[index];
    modalStack.splice(index, 1);
    if (document.body.classList.contains('modal-open')) {
      if (!modalStack.length) {
        document.body.classList.remove('modal-open');
        const appShell = document.querySelector('.app-shell');
        const mobileNav = document.querySelector('.mobile-nav');
        if (appShell) appShell.removeAttribute('inert');
        if (mobileNav) mobileNav.removeAttribute('inert');
      }
    }
    if (typeof record.onClose === 'function') {
      try { record.onClose(); } catch (error) { console.warn(error); }
    }
    if (!modalStack.length) {
      try {
        if (record.restoreFocus && record.restoreFocus.isConnected) record.restoreFocus.focus({ preventScroll: true });
      } catch (error) { /* no-op */ }
    } else {
      const top = modalStack[modalStack.length - 1].layer;
      const best = top.querySelector('input:not([type="hidden"]), select, textarea, button:not([data-close-layer])');
      if (best) setTimeout(() => { try { best.focus({ preventScroll: true }); } catch (error) {} }, 0);
    }
    target.setAttribute('inert','');
    target.querySelectorAll('form[id]').forEach(form=>form.removeAttribute('id'));
    target.classList.add('is-closing');
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180;
    setTimeout(() => target.remove(), delay);
  }

  function closeAllModals() {
    const layers = modalStack.map((item) => item.layer);
    modalStack.slice().forEach((item) => {
      if (typeof item.onClose === 'function') {
        try { item.onClose(); } catch (error) { /* no-op */ }
      }
    });
    modalStack = [];
    layers.forEach((layer) => layer.remove());
    document.body.classList.remove('modal-open');
    const appShell = document.querySelector('.app-shell');
    const mobileNav = document.querySelector('.mobile-nav');
    if (appShell) appShell.removeAttribute('inert');
    if (mobileNav) mobileNav.removeAttribute('inert');
  }

  function confirmDialog(options) {
    const opts = options || {};
    return new Promise((resolve) => {
      let settled = false;
      let layerRef = null;
      layerRef = openModal({
        title: opts.title || '请确认',
        eyebrow: opts.eyebrow || '需要你的确认',
        className: 'modal-confirm-layer',
        sheetClass: 'confirm-sheet',
        body: `<p class="confirm-message">${esc(opts.message || '')}</p>${opts.detail ? `<div class="confirm-detail">${esc(opts.detail)}</div>` : ''}`,
        footer: `
          <button type="button" class="btn btn-ghost" data-close-layer>取消</button>
          <button type="button" class="btn ${opts.danger === false ? 'btn-primary' : 'btn-danger'}" data-confirm-action>${esc(opts.confirmLabel || '确认')}</button>`,
        initialFocus: '[data-confirm-action]',
        onClose: () => {
          if (!settled) { settled = true; resolve(false); }
        },
        onMount: (layer) => {
          const confirmButton = layer.querySelector('[data-confirm-action]');
          if (confirmButton) {
            confirmButton.addEventListener('click', () => {
              settled = true;
              closeModal(layer);
              resolve(true);
            });
          }
        }
      });
    });
  }

  function showToast(message, tone, duration) {
    const type = tone || 'default';
    const iconName = type === 'success' ? 'check' : type === 'warning' || type === 'error' ? 'alert' : 'info';
    if (toastTimer) clearTimeout(toastTimer);
    toastRegion.innerHTML = `<div class="toast toast-${type}">${icon(iconName)}<span></span></div>`;
    const textEl = toastRegion.querySelector('span');
    if (textEl) textEl.textContent = message;
    const toastEl = toastRegion.querySelector('.toast');
    requestAnimationFrame(() => { if (toastEl) toastEl.classList.add('is-visible'); });
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove('is-visible');
      setTimeout(() => { if (toastRegion.contains(toastEl)) toastRegion.innerHTML = ''; }, 220);
    }, duration || 3600);
  }

  function showFormError(form, message) {
    if (!form) return;
    let errorEl = form.querySelector('.form-error');
    if (!errorEl) {
      errorEl = document.createElement('div');
      errorEl.className = 'form-error';
      form.prepend(errorEl);
    }
    errorEl.setAttribute('role', 'alert');
    errorEl.innerHTML = `${icon('alert')}<span></span>`;
    errorEl.querySelector('span').textContent = message;
    errorEl.hidden = false;
    errorEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function hideFormError(form) {
    const errorEl = form && form.querySelector('.form-error');
    if (errorEl) errorEl.hidden = true;
  }

  function parseNumberInput(raw) {
    if (raw === null || raw === undefined) return null;
    const value = String(raw).trim().replace(/，/g, '.').replace(/。/g, '.');
    if (!value) return null;
    if (!/^\d+(?:\.\d+)?$/.test(value)) return NaN;
    return Number(value);
  }

  function finishSave(message, options) {
    const opts = options || {};
    const ok = persist(true);
    closeAllModals();
    renderRoute({ preserveScroll: opts.preserveScroll !== false, silent: true });
    if (!ok) {
      showToast('浏览器无法写入本地存储，记录可能不会保留。请导出备份后检查浏览器设置。', 'error', 7000);
      return false;
    }
    if (message) showToast(message, opts.tone || 'success');
    return true;
  }

  function finishInlineUpdate(message) {
    const ok = persist(true);
    renderRoute({ preserveScroll: true, silent: true, animateCharts: false });
    if (!ok) showToast('浏览器无法写入本地存储，记录可能不会保留。', 'error', 6000);
    else if (message) showToast(message, 'success', 1800);
    return ok;
  }

  function goTo(route) {
    const target = `#/${route}`;
    closeAllModals();
    if (window.location.hash === target) renderRoute({ preserveScroll: false });
    else window.location.hash = target;
  }

  /* ------------------------------------------------------------------------
     LAB MODAL
     ------------------------------------------------------------------------ */
  function labRangeMode(entry, key) {
    const { upperOnly, highExclusive } = M.referenceOptions(entry, key);
    return upperOnly ? (highExclusive ? 'lt' : 'lte') : (highExclusive ? 'open' : 'between');
  }

  function labRowMarkup(key, record) {
    const meta = INDICATORS[key];
    const kindText = indicatorKindText(key);
    const entry = record && record.panel ? record.panel[key] : null;
    const defaults = state.settings.ranges[key] || { low: meta.low, high: meta.high };
    const low = entry ? entry.low : defaults.low;
    const high = entry ? entry.high : defaults.high;
    const ref = entry || defaults;
    const { upperOnly } = M.referenceOptions(ref, key);
    const mode = labRangeMode(ref, key);
    const last = !record && M.recordsWithIndicator(state, key)[0];
    const lastEntry = last && M.getEntry(last, key);
    const offerPrevious = lastEntry && !M.sameReference(lastEntry, ref, key);
    const value = entry ? labInputText(entry.value) : '';
    const options = (choices, selected) => choices.map(([v, label]) =>
      `<option value="${esc(v)}"${selected === v ? ' selected' : ''}>${esc(label)}</option>`).join('');
    return `
      <div class="lab-field-row" data-lab-row="${key}">
        <div class="lab-field-name">
          <span class="lab-abbr">${key}</span>
          <div><strong>${esc(meta.name)}</strong><small>${esc(meta.unit)}${kindText ? ` · ${kindText}` : ''}</small></div>
        </div>
        <div class="lab-field-value">
          <select name="op_${key}" aria-label="${esc(meta.name)} 结果符号">${options([['', '='], ['<', '<'], ['>', '>']], entry?.op || '')}</select>
          <input type="text" inputmode="decimal" name="value_${key}" value="${esc(value)}" placeholder="未检查" autocomplete="off" aria-label="${esc(meta.name)} 数值">
          <span class="lab-live-status tone-muted" aria-live="polite">未填</span>
        </div>
        <details class="lab-range-detail">
          <summary><span>参考</span><span class="range-edit-text">${esc(U.formatEntryRange(ref, key))}</span>${icon('chevron-down')}</summary>
          <div class="lab-range-edit">
            <label><span>范围类型</span><select name="mode_${key}" aria-label="${esc(meta.name)} 参考范围类型">${options([['between', '下限 至 上限'], ['open', '下限 至 < 上限'], ['lt', '< 上限'], ['lte', '≤ 上限']], mode)}</select></label>
            <label ${upperOnly ? 'hidden' : ''}><span>下限</span><input type="text" inputmode="decimal" name="low_${key}" value="${esc(labInputText(low))}" aria-label="${esc(meta.name)}参考下限"></label>
            <label><span>上限</span><input type="text" inputmode="decimal" name="high_${key}" value="${esc(labInputText(high))}" aria-label="${esc(meta.name)}参考上限"></label>
            ${offerPrevious ? `<button type="button" class="lab-range-copy" data-copy-range="${esc(last.id)}">使用上次范围 ${esc(U.formatEntryRange(lastEntry, key))} · ${esc(last.date)} ${esc(last.hospital || '')}</button>` : ''}
          </div>
        </details>
      </div>`;
  }

  function openLabModal(recordId) {
    const record = recordId ? state.records.find((item) => item.id === recordId) : null;
    const hasOptional = record && C.OPTIONAL_GROUPS.some((group) => group.keys.some((key) => Boolean(record.panel && record.panel[key])));
    const hospitalOptions = [...new Set(state.records.map((item) => item.hospital).filter(Boolean))];
    const body = `
      <form id="labForm" class="modal-form" novalidate>
        <div class="form-error" hidden></div>
        <input type="hidden" name="recordId" value="${esc(record ? record.id : '')}">
        <section class="form-section">
          <div class="form-section-heading"><h3>基本信息</h3><span>记录当时的参考范围，回看更准确</span></div>
          <div class="form-grid two-col">
            <label class="field"><span>检查日期 <em>*</em></span><input type="date" name="recordDate" value="${esc(record ? record.date : todayKey())}" max="${todayKey()}" required></label>
            <label class="field"><span>医院 / 实验室</span><input type="text" name="recordHospital" maxlength="60" value="${esc(record ? record.hospital : state.profile.hospital || '')}" placeholder="例如：市第一人民医院" list="hospitalOptions"></label>
            <datalist id="hospitalOptions">${hospitalOptions.map((hospital) => `<option value="${esc(hospital)}">`).join('')}</datalist>
            <label class="field"><span>医生</span><input type="text" name="recordDoctor" maxlength="40" value="${esc(record ? record.doctor : state.profile.doctor || '')}" placeholder="选填"></label>
            <label class="field"><span>是否空腹</span><select name="recordFasting">
              <option value="">未记录</option><option value="yes" ${record?.fasting===true?'selected':''}>空腹</option>
              <option value="no" ${record?.fasting===false?'selected':''}>非空腹</option>
            </select></label>
          </div>
        </section>
        <section class="form-section">
          <div class="form-section-heading"><h3>甲功指标</h3><span>至少填写一项，留空表示本次未检查</span></div>
          <p class="unit-note">${icon('info')}<span>核对报告上的单位和参考范围。单位不同请先向检验科确认换算。报告有 &lt; 或 &gt; 时，先选符号再填数字，也可直接粘贴完整结果。点「参考」可改上下限。</span></p>
          <div class="lab-field-list">
            ${PRIMARY_INDICATORS.map((key) => labRowMarkup(key, record)).join('')}
          </div>
          <details class="advanced-labs" ${hasOptional ? 'open' : ''}>
            <summary>
              <span class="advanced-summary-title">${icon('plus')}更多检查项目</span>
              <span class="advanced-summary-sub">总 T3/T4 · 抗体 · 肝功 · 血常规</span>
              ${icon('chevron-down', 'advanced-chevron')}
            </summary>
            <div class="advanced-lab-groups">
              ${C.OPTIONAL_GROUPS.map((group) => `
                <div class="advanced-lab-group">
                  <div class="advanced-group-title">${esc(group.title)}</div>
                  ${group.keys.map((key) => labRowMarkup(key, record)).join('')}
                </div>`).join('')}
            </div>
          </details>
        </section>
        <section class="form-section">
          <label class="field"><span>备注（选填）</span><textarea name="recordNote" rows="3" maxlength="500" placeholder="例如：这次复查时的心率、身体感受，或医生的简短说明">${esc(record ? record.note : '')}</textarea></label>
        </section>
        <div class="form-privacy-note">${icon('lock')} ${home?'保存到本机，自动与家庭电脑同步。':'数据只保存在本机浏览器，不会上传。'}</div>
      </form>`;
    const footer = `
      <button type="button" class="btn btn-ghost" data-close-layer>取消</button>
      <button type="submit" form="labForm" class="btn btn-primary">${icon('check')}${record ? '保存修改' : '保存这次化验'}</button>`;
    openModal({
      title: record ? '编辑检查记录' : '记录一次化验',
      eyebrow: '甲功检查',
      subtitle: '请你对照原始化验单填写，数值与参考范围会一起保存。',
      className: 'modal-wide',
      sheetClass: 'lab-sheet',
      body,
      footer,
      initialFocus: 'input[name="recordDate"]',
      onMount: (layer) => {
        const form = layer.querySelector('#labForm');
        form.addEventListener('click', (event) => {
          const copy = event.target.closest('[data-copy-range]');
          if (!copy) return;
          const row = copy.closest('[data-lab-row]');
          const key = row.dataset.labRow;
          const previous = state.records.find((item) => item.id === copy.dataset.copyRange);
          const ref = M.getEntry(previous, key);
          if (!ref) return;
          form.elements.namedItem(`mode_${key}`).value = labRangeMode(ref, key);
          form.elements.namedItem(`low_${key}`).value = labInputText(ref.low);
          form.elements.namedItem(`high_${key}`).value = labInputText(ref.high);
          hideFormError(form);
          updateLabRowStatus(row);
          showToast(`已复制 ${key} 参考范围，请核对本次报告。`);
        });
        form.addEventListener('input', (event) => {
          hideFormError(form);
          const row = event.target.closest('[data-lab-row]');
          if (!row) return;
          const key = row.dataset.labRow;
          if (event.target.name === `value_${key}`) {
            const pasted = U.parseLabValue(event.target.value);
            if (pasted?.op) {
              row.querySelector(`[name="op_${key}"]`).value = pasted.op;
              event.target.value = event.target.value.normalize('NFKC').trim().slice(1).trim();
            }
          }
          updateLabRowStatus(row);
        });
        form.querySelectorAll('[data-lab-row]').forEach(updateLabRowStatus);
      }
    });
  }

  function labInputText(value) {
    const n = Number(value);
    return n > 0 && n < 1e-6 ? n.toFixed(12).replace(/0+$/, '') : String(value);
  }

  // Live feedback and save share the same parser so the preview cannot disagree with the record.
  function readLabRow(row) {
    const key = row.dataset.labRow;
    const field = (name) => row.querySelector(`[name="${name}_${key}"]`);
    const valueInput = field('value');
    const mode = field('mode').value;
    const upperOnly = mode === 'lt' || mode === 'lte';
    const highExclusive = mode === 'lt' || mode === 'open';
    const reading = U.parseLabValue(valueInput.value, field('op').value);
    const low = upperOnly ? { value: 0 } : U.parseLabValue(field('low').value);
    const high = U.parseLabValue(field('high').value);
    const validRange = low && high && !low.op && !high.op && low.value < high.value;
    const ref = validRange ? { low: low.value, high: high.value, upperOnly, highExclusive } : null;
    const empty = !valueInput.value.trim();
    const entry = ref && reading ? { ...reading, ...ref, unit: INDICATORS[key].unit } : null;
    return { key, empty, valueInput, upperOnly, ref, reading, entry };
  }

  function updateLabRowStatus(row) {
    if (!row) return;
    const { key, empty, valueInput, upperOnly, ref, reading, entry } = readLabRow(row);
    row.querySelector(`[name="low_${key}"]`).closest('label').hidden = upperOnly;
    const statusEl = row.querySelector('.lab-live-status');
    const summaryEl = row.querySelector('.range-edit-text');
    summaryEl.textContent = ref ? U.formatEntryRange(ref, key) : '请核对范围';
    valueInput.classList.toggle('has-value', !empty);
    valueInput.setAttribute('aria-invalid', !empty && !reading ? 'true' : 'false');
    const status = entry && M.getStatus(entry.value, entry.low, entry.high, entry);
    const bad = !empty && !entry;
    statusEl.className = `lab-live-status tone-${bad ? 'warn' : toneForStatus(status)}`;
    statusEl.textContent = bad ? '待核对' : M.statusCopy(status, key);
    statusEl.title = status === 'unknown' ? '报告只给出界限，无法确定是否在参考范围内' : '';
  }

  function saveLabForm(form) {
    const formData = new FormData(form);
    const date = String(formData.get('recordDate') || '');
    if (!U.isValidDateKey(date)) return showFormError(form, '请选择有效的检查日期。');
    if (date > todayKey()) return showFormError(form, '检查日期不能晚于今天。');
    const panel = {};
    for (const row of form.querySelectorAll('[data-lab-row]')) {
      const { key, empty, reading, entry } = readLabRow(row);
      if (empty) continue;
      if (!entry) {
        const group = row.closest('details.advanced-labs');
        if (group) group.open = true;
        if (!reading) return showFormError(form, `${key} 的数值需要是大于或等于 0 的数字。符号仅支持 < 或 >，请核对原报告。`);
        row.querySelector('.lab-range-detail').open = true;
        return showFormError(form, `${key} 的参考范围下限应小于上限，且不能为负数。请填写数字，范围类型可单独选择。`);
      }
      panel[key] = entry;
    }
    if (!Object.keys(panel).length) return showFormError(form, '请至少填写一项检查结果。');
    const recordId = String(formData.get('recordId') || '');
    const existing = recordId ? state.records.find((record) => record.id === recordId) : null;
    const record = {
      id: existing ? existing.id : U.uid('lab'),
      date,
      hospital: String(formData.get('recordHospital') || '').trim(),
      doctor: String(formData.get('recordDoctor') || '').trim(),
      fasting: ({yes:true,no:false})[formData.get('recordFasting')] ?? null,
      panel,
      note: String(formData.get('recordNote') || '').trim(),
      createdAt: existing ? existing.createdAt : new Date().toISOString()
    };
    if (existing) {
      state.records = state.records.map((item) => item.id === existing.id ? record : item);
    } else {
      state.records.push(record);
    }
    const abnormal = Object.keys(panel).filter((key) => ['low', 'high'].includes(M.entryStatus(record, key))).length;
    const message = existing
      ? (abnormal ? '检查记录已更新，本次有指标偏离参考范围。' : '检查记录已更新。')
      : (abnormal ? `已保存。本次有 ${abnormal} 项指标偏离参考范围。` : '检查记录已保存。');
    finishSave(message);
  }

  /* ------------------------------------------------------------------------
     DAILY CHECK-IN MODAL
     ------------------------------------------------------------------------ */
  function dailyHistoryRow(entry) {
    const symptoms = SYMPTOMS.filter((item) => entry.symptoms[item.key] > 0)
      .map((item) => item.short + '·' + SEVERITY[entry.symptoms[item.key]].label);
    const flags = FLAGS.filter((item) => entry.flags.includes(item.key)).map((item) => item.name);
    const feeling = FEELINGS.find((item) => item.key === entry.feeling && item.key !== 'unrated');
    const fields = [
      feeling ? feeling.name : '',
      entry.heartRate != null ? `心率 ${entry.heartRate} 次/分` : '',
      entry.weight != null ? `体重 ${entry.weight} kg` : '',
      entry.sleepHours != null ? `睡眠 ${entry.sleepHours} 小时` : ''
    ].filter(Boolean);
    return `<li>
      <button type="button" class="wb-history-row" data-action="new-daily" data-date="${esc(entry.date)}">
        <span class="wb-history-date">${esc(pageDateLabel(entry.date))}<small>${esc(U.weekdayCN(entry.date))}</small></span>
        <span class="wb-history-copy">
          ${fields.length ? `<strong>${esc(fields.join(' · '))}</strong>` : ''}
          ${symptoms.length ? `<span>${esc(symptoms.join('　'))}</span>` : Object.keys(entry.symptoms).length ? '<span>勾选的症状均为无</span>' : ''}
          ${flags.length ? `<span class="wb-history-flag">${icon('alert')}${esc(flags.join('、'))}</span>` : ''}
          ${entry.note ? `<span class="wb-history-note">${esc(entry.note)}</span>` : ''}
        </span>
        <span class="wb-history-edit">${icon('edit')} 编辑</span>
      </button></li>`;
  }

  function openDailyHistory() {
    const today = todayKey();
    const logs = state.daily.filter((entry) => entry.date <= today)
      .sort((a, b) => b.date.localeCompare(a.date));
    const week = Array.from({ length: 7 }, (_, idx) => U.dateKey(U.addDays(today, idx - 6)));
    const recorded = new Set(logs.map((entry) => entry.date));
    const weekButtons = week.map((date) => {
      const done = recorded.has(date);
      const label = `${dateWithWeekday(date)}，${done ? '查看或编辑' : '补记'}`;
      return `<button type="button" class="wb-day${done ? ' has-log' : ''}" data-date="${date}" data-action="new-daily" aria-label="${esc(label)}">
        <small>${date === today ? '今天' : U.weekdayCN(date)}</small>
        <strong>${Number(date.slice(-2))}</strong>${icon(done ? 'check' : 'plus')}
      </button>`;
    }).join('');
    const body = `
      <div class="wb-history">
        <div class="wb-history-top"><h3>最近 7 天</h3><span>已记录 ${week.filter((d) => recorded.has(d)).length} 天</span></div>
        <div class="wb-week">${weekButtons}</div>
        <div class="wb-lookup">
          <label class="field"><span>选择其他日期</span>
            <input type="date" name="historyDate" value="${U.dateKey(U.addDays(today, -1))}" max="${today}" required>
          </label>
          <button type="button" class="btn btn-primary" data-day-lookup>查看或补记</button>
        </div>
        <p role="alert" class="wb-lookup-error" hidden>请选择有效日期，不能晚于今天。</p>
        <div class="wb-history-top"><h3>历史记录</h3><span>共 ${logs.length} 天</span></div>
        ${logs.length ? '<ul class="wb-history-list"></ul>' : '<p class="wb-history-empty">还没有状态记录。选一个日期，从心率或感受开始。</p>'}
        ${logs.length > 14 ? '<button type="button" class="btn btn-ghost wb-load-more" data-days-more>查看更早记录</button>' : ''}
      </div>`;
    openModal({
      title: '状态历史与补记',
      eyebrow: '每日状态',
      subtitle: '选择日期可以查看、编辑或补记。每个日期保留一条记录。',
      className: 'modal-wide',
      sheetClass: 'wb-history-sheet',
      initialFocus: '.modal-close',
      body,
      onMount(layer) {
        const input = layer.querySelector('[name="historyDate"]');
        const error = layer.querySelector('.wb-lookup-error');
        const lookup = layer.querySelector('[data-day-lookup]');
        const go = () => {
          if (!U.isValidDateKey(input.value) || input.value > todayKey()) {
            error.hidden = false;
            input.focus();
            return;
          }
          openDailyModal(input.value);
        };
        input.addEventListener('input', () => { error.hidden = true; });
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') { event.preventDefault(); go(); }
        });
        lookup.addEventListener('click', go);
        const more = layer.querySelector('[data-days-more]');
        const list = layer.querySelector('.wb-history-list');
        let pageStart = 0;
        const loadNext = () => {
          const firstAdded = pageStart;
          list.insertAdjacentHTML('beforeend', logs.slice(pageStart, pageStart + 14).map(dailyHistoryRow).join(''));
          pageStart += 14;
          if (more) more.hidden = pageStart >= logs.length;
          if (firstAdded && list.children[firstAdded]) {
            list.children[firstAdded].querySelector('button').focus({ preventScroll: true });
          }
        };
        if (list) loadNext();
        if (more) more.addEventListener('click', loadNext);
      }
    });
  }

  function dailyWarnings(flags) {
    const warnings = [];
    if (flags.includes('fever') || flags.includes('sore_throat')) warnings.push(bloodWarning);
    if (flags.includes('jaundice') || flags.includes('dark_urine')) warnings.push(liverWarning);
    if (flags.includes('rash')) warnings.push('广泛皮疹请立即就医，若出现唇舌或咽喉肿胀、喘不过气，请立即拨打 120。');
    if (flags.includes('vision')) warnings.push('视力下降或视野缺损请立即到眼科急诊。');
    return warnings.map((message) => `<p>${esc(message)}</p>`).join('');
  }

  function openDailyModal(date = todayKey()) {
    if (!U.isValidDateKey(date) || date > todayKey()) return;
    const isToday = date === todayKey();
    const existing = M.latestDaily(state, date);
    const entry = existing || {
      heartRate: null, weight: null, sleepHours: null, symptoms: {}, flags: [], feeling: 'unrated', note: ''
    };
    const body = `
      <form id="dailyForm" class="modal-form daily-form" data-date="${date}" novalidate>
        <div class="form-error" hidden></div>
        <div class="wb-date-bar">
          <div><strong>${esc(U.formatDate(date))} · ${esc(U.weekdayCN(date))}</strong>
            <span>${existing ? '已载入这一天的记录' : '未填写的项目将留空'}</span>
          </div>
          <button class="btn btn-secondary" data-history-switch type="button">${icon('calendar')}历史与补记</button>
        </div>
        <section class="form-section">
          <div class="form-section-heading"><h3>身体数据</h3><span>选填</span></div>
          <div class="vitals-form-grid">
            <label class="vitals-input"><span class="vitals-input-icon">${icon('heart')}</span><span class="vitals-input-copy"><span>静息心率</span><span class="inline-input"><input type="number" name="dailyHeartRate" inputmode="numeric" min="20" max="300" step="1" value="${entry.heartRate ?? ''}" placeholder="—"><small>bpm</small></span></span></label>
            <label class="vitals-input"><span class="vitals-input-icon">${icon('scale')}</span><span class="vitals-input-copy"><span>体重</span><span class="inline-input"><input type="number" name="dailyWeight" inputmode="decimal" min="20" max="300" step="any" value="${entry.weight ?? ''}" placeholder="—"><small>kg</small></span></span></label>
            <label class="vitals-input"><span class="vitals-input-icon">${icon('moon')}</span><span class="vitals-input-copy"><span>睡眠时长</span><span class="inline-input"><input type="number" name="dailySleep" inputmode="decimal" min="0" max="24" step="any" value="${entry.sleepHours ?? ''}" placeholder="—"><small>小时</small></span></span></label>
          </div>
        </section>
        <section class="form-section">
          <div class="form-section-heading"><h3>身体感受</h3><button type="button" class="text-button" data-clear-symptoms>清除选择</button></div>
          <div class="symptom-grid">
            ${SYMPTOMS.map((symptom) => {
              const current = entry.symptoms[symptom.key];
              return `<div class="symptom-input-row">
                <span class="symptom-input-name">${esc(symptom.name)}</span>
                <div class="severity-picker" role="radiogroup" aria-label="${esc(symptom.name)}严重程度">
                  ${SEVERITY.map((item) => `
                    <label class="severity-option sev-${item.level}">
                      <input type="radio" name="sym_${symptom.key}" value="${item.level}" ${current === item.level ? 'checked' : ''}>
                      <span>${item.label}</span>
                    </label>`).join('')}
                </div>
              </div>`;
            }).join('')}
          </div>
        </section>
        <section class="form-section">
          <div class="form-section-heading"><h3>整体感觉</h3><span>选填</span></div>
          <div class="feeling-picker" role="radiogroup" aria-label="整体感觉">
            ${FEELINGS.map((feeling) => `
              <label class="feeling-option">
                <input type="radio" name="dailyFeeling" value="${feeling.key}" ${entry.feeling === feeling.key ? 'checked' : ''}>
                <span>${esc(feeling.name)}</span>
              </label>`).join('')}
          </div>
        </section>
        <section class="form-section safety-check-section">
          <div class="form-section-heading"><h3>需要就医的情况</h3></div>
          <p class="safety-check-intro">${emergencyWarning}</p>
          <div class="flag-options">
            ${FLAGS.map((flag) => `
              <label class="flag-option">
                <input type="checkbox" name="flag_${flag.key}" value="${flag.key}" ${entry.flags.includes(flag.key) ? 'checked' : ''}>
                <span class="flag-checkbox">${icon('check')}</span>
                <span><strong>${esc(flag.name)}</strong><small>${esc(flag.hint)}</small></span>
              </label>`).join('')}
          </div>
          <div class="wb-safety-response" role="alert"></div>
        </section>
        <section class="form-section">
          <label class="field"><span>补充记录（选填）</span><textarea name="dailyNote" rows="3" maxlength="400" placeholder="例如，午后心悸，休息 20 分钟后缓解">${esc(entry.note || '')}</textarea></label>
        </section>
      </form>`;
    openModal({
      title: isToday ? (existing ? '更新今日状态' : '今日状态打卡') : (existing ? '编辑历史状态' : '补记身体状态'),
      eyebrow: '每日状态',
      subtitle: '尽量在安静休息后测量静息心率。出现紧急情况请先就医。',
      className: 'modal-wide',
      sheetClass: 'daily-sheet',
      initialFocus: '.modal-close',
      body,
      footer: `${existing ? `<button type="button" class="btn btn-ghost wb-delete" data-delete-day aria-label="删除当天的状态记录">${icon('trash')}<span>删除</span></button>` : ''}<button type="button" class="btn btn-ghost" data-close-layer>取消</button><button type="submit" form="dailyForm" class="btn btn-primary">${icon('check')}${existing ? '保存更新' : isToday ? '保存今日状态' : '保存补记'}</button>`,
      onMount: (layer) => {
        const form = layer.querySelector('#dailyForm');
        const snapshot = () => JSON.stringify(Array.from(new FormData(form)));
        const initial = snapshot();
        form.addEventListener('input', () => hideFormError(form));
        const response = form.querySelector('.wb-safety-response');
        const displayWarnings = () => {
          const flags = Array.from(form.querySelectorAll('.flag-option input:checked'), (el) => el.value);
          response.innerHTML = flags.length ? '<strong>如果现在仍有这些情况</strong>' + dailyWarnings(flags) : '';
        };
        form.querySelector('.flag-options').addEventListener('change', displayWarnings);
        displayWarnings();
        form.querySelector('[data-clear-symptoms]').addEventListener('click', () => {
          form.querySelectorAll('.symptom-grid input').forEach((input) => { input.checked = false; });
        });
        form.querySelector('[data-history-switch]').addEventListener('click', async () => {
          if (snapshot() !== initial && !(await confirmDialog({
            title: '放弃本次修改？', message: '切换日期会丢失尚未保存的内容。', confirmLabel: '放弃并切换'
          }))) return;
          if (!modalStack.some((item) => item.layer === layer)) return;
          if (modalStack.some((item) => item.layer.querySelector('.wb-history-sheet'))) closeModal(layer);
          else { closeAllModals(); openDailyHistory(); }
        });
        const remove = layer.querySelector('[data-delete-day]');
        if (remove) remove.addEventListener('click', async () => {
          const confirmed = await confirmDialog({
            title: '删除这一天的记录？',
            message: `将删除 ${U.formatDate(date)} 的身体数据、症状和备注。不能自动撤销。`,
            confirmLabel: '删除记录'
          });
          if (!confirmed) return;
          state.daily = state.daily.filter((item) => item.date !== date);
          finishSave('已删除当天的状态记录。');
        });
      }
    });
  }

  function saveDailyForm(form) {
    const date = form.dataset.date;
    if (!U.isValidDateKey(date) || date > todayKey()) return showFormError(form, '请选择不晚于今天的日期。');
    const formData = new FormData(form);
    const parseOptional = (name, min, max, label) => {
      const input = form.elements.namedItem(name);
      const raw = String(formData.get(name) || '').trim();
      if (!raw && !input.validity.badInput) return null;
      const value = Number(raw);
      if (input.validity.badInput || !Number.isFinite(value) || value < min || value > max) {
        showFormError(form, `${label}需在 ${min} 至 ${max} 之间，未测量可留空。`);
        return NaN;
      }
      return value;
    };
    const heartRate = parseOptional('dailyHeartRate', 20, 300, '静息心率');
    if (Number.isNaN(heartRate)) return;
    if (heartRate !== null && !Number.isInteger(heartRate)) return showFormError(form, '静息心率请填写整数。');
    const weight = parseOptional('dailyWeight', 20, 300, '体重');
    if (Number.isNaN(weight)) return;
    const sleepHours = parseOptional('dailySleep', 0, 24, '睡眠时长');
    if (Number.isNaN(sleepHours)) return;
    const symptoms = {};
    SYMPTOMS.forEach((symptom) => {
      const chosen = formData.get(`sym_${symptom.key}`);
      if (chosen !== null) symptoms[symptom.key] = Number(chosen);
    });
    const flags = FLAGS.filter((flag) => Boolean(formData.get(`flag_${flag.key}`))).map((flag) => flag.key);
    const feeling = formData.get('dailyFeeling') || 'unrated';
    const note = String(formData.get('dailyNote') || '').trim();
    if ([heartRate, weight, sleepHours].every((item) => item === null) &&
        !Object.keys(symptoms).length && !flags.length && !note && feeling === 'unrated') {
      return showFormError(form, '至少填写一项身体数据、感受、关注情况或备注。');
    }
    const existing = M.latestDaily(state, date);
    const entry = {
      id: existing ? existing.id : U.uid('daily'),
      date, heartRate, weight, sleepHours, symptoms, flags, feeling, note,
      createdAt: existing ? existing.createdAt : new Date().toISOString()
    };
    if (existing) state.daily = state.daily.map((item) => item.date === date ? entry : item);
    else state.daily.push(entry);
    const message = date === todayKey() ? '今日状态已记录。' : `已保存 ${pageDateLabel(date)} 的状态。`;
    const saved = finishSave(message);
    if (saved && flags.length && date === todayKey()) {
      openModal({
        title: '如有以下情况，请立即就医',
        eyebrow: '用药与安全',
        className: 'modal-narrow',
        body: `<div class="wb-safety-response">${dailyWarnings(flags)}<p>${emergencyWarning}</p></div>`,
        footer: `<a class="btn btn-secondary" href="#/learn">查看就医提示</a><button type="button" class="btn btn-primary" data-close-layer>知道了</button>`
      });
    }
  }

  /* ------------------------------------------------------------------------
     MEDICATION MODAL
     ------------------------------------------------------------------------ */
  function openMedicationModal(medId, operation = 'edit') {
    const med = medId ? state.medications.find((item) => item.id === medId) : null;
    if (medId && !med) return;
    const adjusting = operation === 'adjust';
    const resuming = operation === 'resume';
    const branching = adjusting || resuming;
    const editing = !!med && !branching;
    const today = todayKey();
    const times = ['', '', ''];
    if (med) med.schedule.forEach((dose, index) => { times[index] = dose.time; });
    const lastLog = med && latestDoseLog(med);
    const tomorrow = U.dateKey(U.addDays(today, 1));
    const startDate = editing ? med.startDate : adjusting && (lastLog === today || med.startDate === today) ? tomorrow : today;
    const mode = operation === 'history' ? 'history'
      : med && med.paused ? 'paused'
      : !med ? 'timed'
      : med.schedule.length ? (times[0] ? 'timed' : 'daily')
      : (editing && !med.active ? 'history' : 'plan');
    const active = !editing || med.active;
    const category = med && med.category;
    const categories = category && !MED_CATEGORIES.includes(category) ? MED_CATEGORIES.concat([category]) : MED_CATEGORIES;
    const modeLabels = { timed: '按时间打卡', daily: '每日一次，不指定时间', plan: '只记计划，不打卡', history: '仅补记历史剂量', paused: '记录停药区间' };
    const options = branching ? ['timed', 'daily', 'plan'] : ['timed', 'daily', 'plan', 'history', 'paused'];
    const body = `
      <form id="medForm" class="modal-form" novalidate>
        <div class="form-error" hidden></div>
        <input type="hidden" name="medId" value="${esc(med ? med.id : '')}">
        <input type="hidden" name="medOperation" value="${operation}">
        ${branching ? `<div class="rx-from">原计划　<strong>${esc(med.name)} · ${esc(med.amount || '剂量未记录')}</strong><p>${adjusting ? '原计划将保留到新方案开始的前一天。' : '将新建一段用药记录，保留之前的停药间隔。'}</p></div>` : ''}
        <section class="form-section">
          <div class="form-grid two-col">
            <label class="field"><span>药物名称 <em>*</em></span><input type="text" name="medName" maxlength="60" value="${esc(med ? med.name : '')}" placeholder="如甲巯咪唑片" ${branching ? 'readonly' : ''} required></label>
            <label class="field"><span>商品名 / 备注名</span><input type="text" name="medBrand" maxlength="40" value="${esc(med ? med.brand : '')}" placeholder="如赛治"></label>
            <label class="field"><span>类别</span><select name="medCategory">${categories.map((item) => `<option value="${esc(item)}" ${item === category ? 'selected' : ''}>${esc(item)}</option>`).join('')}</select></label>
            <label class="field"><span>记录方式</span><select name="medMode">${options.map((key) => `<option value="${key}" ${mode === key ? 'selected' : ''}>${modeLabels[key]}</option>`).join('')}</select></label>
            <label class="field" data-rx-amount><span>${adjusting ? '新剂量' : '剂量与单位'}</span><input type="text" name="medAmount" maxlength="40" value="${esc(med && !med.paused && !adjusting ? med.amount : '')}" placeholder="请照抄医嘱中的剂量"></label>
            <label class="field"><span>${branching ? '新方案开始日' : '开始日期'} <em>*</em></span><input type="date" name="medStartDate" value="${esc(startDate)}" required></label>
            <div class="field full" data-rx-times><span>服用时间</span><div class="time-input-grid">${times.map((time, index) => `<label class="time-input"><span>第 ${index+1} 次</span><input type="time" name="medTime" value="${esc(time)}" aria-label="第 ${index + 1} 次服药时间"></label>`).join('')}</div><small class="field-hint">按医嘱添加时刻。每天一次且没有固定时间时，可改选「每日一次，不指定时间」。</small></div>
            <label class="checkbox-field full" data-rx-active><input type="checkbox" name="medActive" ${active ? 'checked' : ''}><span class="checkbox-ui">${icon('check')}</span><span>持续使用，不设置结束日期</span></label>
            <label class="field full" data-rx-end><span>结束日期（不含当天）</span><input type="date" name="medEndDate" value="${esc(editing && med.endDate || (lastLog === today ? tomorrow : today))}"><small class="field-hint">填写停用或换方案的第一天。补记停药区间时，填写恢复用药的第一天。</small></label>
            <label class="field full" data-rx-instruction><span>服用说明</span><input type="text" name="medInstruction" maxlength="100" value="${esc(med && !branching ? med.instruction : '')}" placeholder="餐前或餐后、交替用量等"></label>
            <label class="field full"><span>备注</span><textarea name="medNote" rows="2" maxlength="300" placeholder="可记录调整原因、症状、医生交代的事项">${esc(editing ? med.note : '')}</textarea></label>
          </div>
        </section>
        <div class="med-form-note">${icon('shield')} ${editing && med.active ? '修改此处会更正整段记录。医生更改剂量时，请用「记录调量」来保留原方案。' : '只记录已确认的医嘱。请勿根据打卡状态自行调整用量或补服。'}</div>
      </form>`;
    const footer = `
      ${editing ? `<button type="button" class="btn btn-danger-ghost delete-in-modal" data-action="delete-med" data-id="${esc(med.id)}">${icon('trash')}删除记录</button>` : ''}
      <button type="button" class="btn btn-ghost" data-close-layer>取消</button>
      <button type="submit" form="medForm" class="btn btn-primary">${icon('check')}${branching ? '保存新方案' : '保存记录'}</button>`;
    openModal({
      title: adjusting ? '记录医嘱调量' : resuming ? '登记恢复用药' : editing ? '编辑用药记录' : operation === 'history' ? '补记用药历史' : '添加药物',
      className: 'modal-narrow rx-editor',
      body, footer,
      initialFocus: branching ? 'input[name="medAmount"]' : 'input[name="medName"]',
      onMount: (layer) => {
        const form = layer.querySelector('#medForm');
        function showFields() {
          const value = form.elements.medMode.value;
          const archived = ['history', 'paused'].includes(value);
          form.querySelector('[data-rx-amount]').hidden = value === 'paused';
          form.querySelector('[data-rx-instruction]').hidden = value === 'paused';
          form.querySelector('[data-rx-times]').hidden = value !== 'timed';
          form.querySelector('[data-rx-active]').hidden = archived || branching;
          form.querySelector('[data-rx-end]').hidden = !archived && form.elements.medActive.checked;
        }
        showFields();
        form.addEventListener('input', () => hideFormError(form));
        form.addEventListener('change', showFields);
      }
    });
  }

  function saveMedicationForm(form) {
    const formData = new FormData(form);
    const field = (name) => String(formData.get(name) || '').trim();
    const invalid = (message) => showFormError(form, message);
    const mode = field('medMode');
    const paused = mode === 'paused';
    const active = !paused && mode !== 'history' && formData.has('medActive');
    const name = field('medName');
    const operation = field('medOperation');
    const adjusting = operation === 'adjust';
    const branching = adjusting || operation === 'resume';
    const existingId = field('medId');
    const existing = existingId && state.medications.find((item) => item.id === existingId);
    const editing = existing && !branching;
    if (existingId && !existing) return invalid('该记录已变更，请重新打开。');
    if (!name) return invalid('请填写药物名称。');
    const startDate = field('medStartDate');
    const endDate = active ? '' : field('medEndDate');
    if (!U.isValidDateKey(startDate)) return invalid('请选择有效的开始日期。');
    if (!active && (!U.isValidDateKey(endDate) || endDate < startDate)) return invalid('请填写结束日期，不能早于开始日期。');
    if (['paused', 'history'].includes(mode) && endDate === startDate) return invalid('日期区间不含结束当天。只记一天时，请将结束日期选为次日。');
    if (adjusting && startDate <= existing.startDate) return invalid('新方案应晚于原方案开始日。若同日更正，请直接编辑原记录。');
    if (operation === 'resume' && startDate < existing.endDate) return invalid('恢复日期不能早于原方案结束日期。');
    const times = mode === 'daily' ? [''] : mode === 'timed' ? formData.getAll('medTime').filter(Boolean).sort() : [];
    if (mode === 'timed' && !times.length) return invalid('请填写打卡时间，或在「记录方式」中选择不指定时间。');
    if (new Set(times).size !== times.length) return invalid('同一时刻填写了多次，请逐项核对。');
    const amount = paused ? '暂停' : field('medAmount');
    if (branching && !amount) return invalid('请填写本次医嘱规定的剂量。');
    const schedule = times.map((time) => {
      const previous = editing && existing.schedule.find((dose) => dose.time === time);
      const keep = previous && amount === existing.amount;
      return { time, amount: (keep && previous.amount) || amount || '按医嘱' };
    });
    if (existing) {
      const last = latestDoseLog(existing);
      if (adjusting && last && startDate <= last) return invalid('原方案在' + U.formatDate(last) + '还有打卡。请确认医嘱生效日，或先更正打卡。');
      if (editing && last) {
        const lost = Object.keys(state.medLogs).some((day) => Object.keys(state.medLogs[day]).some((key) =>
          key.startsWith(existing.id + '|') && (day < startDate || (endDate && day >= endDate) || !times.includes(key.slice(existing.id.length+1)))
        ));
        if (lost) return invalid('修改后会丢失已有打卡。请核对起止日、打卡时间，或使用「记录调量」留存旧方案。');
        if (existing.active && amount !== existing.amount) return invalid('该计划已有打卡，请从「记录调量」新增一段医嘱，保留原剂量。');
      }
    }

    const med = {
      id: editing ? existing.id : U.uid('med'),
      name,
      brand: field('medBrand'),
      category: field('medCategory') || '其他',
      amount, schedule,
      instruction: paused ? '' : field('medInstruction'),
      startDate, endDate, active, paused,
      note: field('medNote')
    };
    const overlap = state.medications.some((m) => {
      if (m === existing || medicationNameKey(m) !== medicationNameKey(med)) return false;
      if (!m.active && (!m.endDate || m.startDate === m.endDate)) return false;
      return (!endDate || m.startDate < endDate) && (m.active || startDate < m.endDate);
    });
    if (overlap && startDate !== endDate) return invalid('该药已有重叠的用药或停药日期。请核对日期，或从原方案选择「记录调量」。');
    if (editing) {
      state.medications = state.medications.map((item) => item === existing ? med : item);
    } else {
      if (adjusting) {
        existing.active = false;
        existing.endDate = startDate;
      }
      state.medications.push(med);
    }
    finishSave(branching ? '新方案已保存，原方案仍可回看。' : '已保存用药记录。');
  }

  /* ------------------------------------------------------------------------
     VISIT MODAL
     ------------------------------------------------------------------------ */
  function defaultPrepText() {
    return ['确认预约与就诊地点', '整理近期化验单和用药清单', '写下想问医生的问题'].join('\n');
  }

  function openVisitModal(visitId) {
    const visit = visitId ? state.visits.find((item) => item.id === visitId) : null;
    const prepText = visit && visit.prep && visit.prep.length ? visit.prep.map((item) => item.text).join('\n') : defaultPrepText();
    const body = `
      <form id="visitForm" class="modal-form" novalidate>
        <div class="form-error" hidden></div>
        <input type="hidden" name="visitId" value="${esc(visit ? visit.id : '')}">
        <section class="form-section">
          <div class="form-section-heading"><h3>复查安排</h3><span>以医院预约信息为准</span></div>
          <div class="form-grid two-col">
            <label class="field"><span>日期 <em>*</em></span><input type="date" name="visitDate" value="${esc(visit ? visit.date : '')}" required></label>
            <label class="field"><span>时间</span><input type="time" name="visitTime" value="${esc(visit ? visit.time : '')}"></label>
            <label class="field"><span>类型</span><input type="text" name="visitType" maxlength="60" value="${esc(visit ? visit.type : '内分泌科复查')}" placeholder="例如：内分泌科复查"></label>
            <label class="field"><span>医院</span><input type="text" name="visitHospital" maxlength="60" value="${esc(visit ? visit.hospital : state.profile.hospital || '')}" placeholder="例如：市第一人民医院"></label>
            <label class="field"><span>医生</span><input type="text" name="visitDoctor" maxlength="40" value="${esc(visit ? visit.doctor : state.profile.doctor || '')}" placeholder="选填"></label>
            <label class="field"><span>地点 / 诊室</span><input type="text" name="visitLocation" maxlength="80" value="${esc(visit ? visit.location : '')}" placeholder="例如：门诊楼 3 层"></label>
            <label class="field full"><span>复查项目</span><input type="text" name="visitPurpose" maxlength="120" value="${esc(visit ? visit.purpose : '')}" placeholder="例如：复查甲功、肝功与血常规"></label>
          </div>
        </section>
        <section class="form-section">
          <div class="form-section-heading"><h3>准备事项</h3><span>每行一项</span></div>
          <label class="field"><textarea name="visitPrep" rows="4" maxlength="600" placeholder="每行写一项准备">${esc(prepText)}</textarea></label>
          <p class="field-hint">已有事项会保留勾选状态。具体空腹、停药等要求请以医院通知和医生意见为准。</p>
        </section>
        <section class="form-section">
          <label class="field"><span>备注</span><textarea name="visitNotes" rows="3" maxlength="500" placeholder="例如：带上上次的化验单；如有不适提前联系">${esc(visit ? visit.notes : '')}</textarea></label>
        </section>
      </form>`;
    const footer = `
      ${visit ? `<button type="button" class="btn btn-danger-ghost delete-in-modal" data-action="delete-visit" data-id="${esc(visit.id)}">${icon('trash')}删除</button>` : ''}
      <button type="button" class="btn btn-ghost" data-close-layer>取消</button>
      <button type="submit" form="visitForm" class="btn btn-primary">${icon('check')}${visit ? '保存修改' : '保存安排'}</button>`;
    openModal({
      title: visit ? '编辑复查安排' : '安排一次复查',
      eyebrow: '复查与就诊',
      subtitle: '把已经确定的日期与准备事项记下来，也可以随时修改。',
      className: 'modal-narrow',
      body,
      footer,
      initialFocus: 'input[name="visitDate"]',
      onMount: (layer) => {
        const form = layer.querySelector('#visitForm');
        form.addEventListener('input', () => hideFormError(form));
      }
    });
  }

  function saveVisitForm(form) {
    const formData = new FormData(form);
    const date = String(formData.get('visitDate') || '');
    if (!U.isValidDateKey(date)) return showFormError(form, '请选择有效的复查日期。');
    const existingId = String(formData.get('visitId') || '');
    const existing = existingId ? state.visits.find((item) => item.id === existingId) : null;
    const seenPrepText = new Set();
    const prepLines = String(formData.get('visitPrep') || '').split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => {
        if (!line || seenPrepText.has(line)) return false;
        seenPrepText.add(line);
        return true;
      })
      .slice(0, 20);
    const prep = prepLines.map((text) => {
      const matched = existing && (existing.prep || []).find((item) => item.text === text);
      return { id: matched ? matched.id : U.uid('prep'), text, done: matched ? Boolean(matched.done) : false };
    });
    const visitTime = String(formData.get('visitTime') || '');
    const visit = {
      id: existing ? existing.id : U.uid('visit'),
      date,
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(visitTime) ? visitTime : '',
      type: String(formData.get('visitType') || '').trim() || '内分泌科复查',
      hospital: String(formData.get('visitHospital') || '').trim(),
      doctor: String(formData.get('visitDoctor') || '').trim(),
      location: String(formData.get('visitLocation') || '').trim(),
      purpose: String(formData.get('visitPurpose') || '').trim(),
      notes: String(formData.get('visitNotes') || '').trim(),
      prep
    };
    if (existing) {
      state.visits = state.visits.map((item) => item.id === existing.id ? visit : item);
    } else {
      state.visits.push(visit);
    }
    finishSave(existing ? '复查安排已更新。' : '复查安排已保存。');
  }

  /* ------------------------------------------------------------------------
     RECORD DETAIL MODAL
     ------------------------------------------------------------------------ */
  function openRecordDetails(recordId) {
    const record = state.records.find((item) => item.id === recordId);
    if (!record) { showToast('没有找到这条记录，可能已被删除。', 'warning'); return; }
    const history = M.sortedRecords(state, false);
    const older = history.slice(history.findIndex((item) => item.id === record.id) + 1);
    const entries = INDICATOR_ORDER.filter((key) => M.getEntry(record, key));
    const summary = M.corePanelSummary(record);
    const body = `
      <div class="record-detail">
        <div class="record-detail-hero">
          <div class="record-detail-date">
            <span>${U.fromDateKey(record.date).getFullYear()}</span>
            <strong>${String(U.fromDateKey(record.date).getMonth() + 1).padStart(2, '0')}.${String(U.fromDateKey(record.date).getDate()).padStart(2, '0')}</strong>
            <small>${U.weekdayCN(record.date)}</small>
          </div>
          <div class="record-detail-heading">
            <span class="record-detail-eyebrow">检查记录</span>
            <h3>${esc(record.hospital || '未填写医院 / 实验室')}</h3>
            <p>${esc(pageDateLabel(record.date))}${record.doctor ? ` · ${esc(record.doctor)}` : ''}${record.fasting === true ? ' · 空腹' : record.fasting === false ? ' · 非空腹' : ''}</p>
          </div>
          <div class="record-detail-summary">
            ${coreResultPill(summary, true)}
            <span>${entries.length} 项已记录</span>
          </div>
        </div>
        <div class="detail-metrics-list">
          <div class="detail-metrics-head"><span>指标</span><span>结果</span><span>参考范围</span><span>状态</span><span>较上次</span></div>
          ${entries.map((key) => {
            const meta = INDICATORS[key];
            const entry = record.panel[key];
            const status = M.entryStatus(record, key);
            const ref = M.getReference(record, key);
            const previous = older.find((item) => M.getEntry(item, key));
            return `
              <div class="detail-metric-row">
                <span class="detail-metric-name"><strong>${key}</strong><small>${esc(meta.name)}</small></span>
                <span class="detail-metric-reading">${esc(U.formatEntry(entry, key))}<small>${esc(meta.unit)}</small></span>
                <span class="detail-metric-ref">${esc(U.formatEntryRange(ref, key))}</span>
                <span>${statusPill(status, key)}</span>
                <span class="detail-metric-delta">${labDelta(key, record, previous)}</span>
              </div>`;
          }).join('')}
        </div>
        ${record.note ? `<div class="record-detail-note"><span>本次备注</span><p>${nl2br(record.note)}</p></div>` : ''}
        <div class="record-detail-meta">记录创建于 ${esc(U.formatDate(U.dateKey(new Date(record.createdAt)), { year: true }))}。参考范围来自本次录入的化验单。</div>
      </div>`;
    openModal({
      title: '检查详情',
      eyebrow: '甲功档案',
      className: 'modal-wide',
      sheetClass: 'record-detail-sheet',
      body,
      footer: `
        <button type="button" class="btn btn-danger-ghost delete-in-modal" data-action="delete-record" data-id="${esc(record.id)}">${icon('trash')}删除</button>
        <button type="button" class="btn btn-ghost" data-close-layer>关闭</button>
        <button type="button" class="btn btn-primary" data-action="edit-record" data-id="${esc(record.id)}">${icon('edit')}编辑记录</button>`
    });
  }

  /* ------------------------------------------------------------------------
     ONBOARDING + SUMMARY QUESTIONS + MORE MENU
     ------------------------------------------------------------------------ */
  function openStartFreshModal() {
    const body = `
      <form id="profileSetupForm" class="modal-form onboarding-form" novalidate>
        <div class="form-error" hidden></div>
        <div class="onboarding-intro">
          <span class="onboarding-mark">${icon('activity')}</span>
          <p>演示数据会被清除，你现在输入的信息会保存在本机浏览器里。没有任何内容会上传到云端。</p>
        </div>
        <div class="form-grid two-col">
          <label class="field full"><span>怎么称呼你 <em>*</em></span><input type="text" name="setupName" maxlength="24" placeholder="例如：林岚" autocomplete="nickname" required></label>
          <label class="field"><span>性别</span><select name="setupSex"><option value="">请选择</option>${['女', '男', '其他 / 不愿透露'].map((sex) => `<option value="${sex}">${sex}</option>`).join('')}</select></label>
          <label class="field"><span>出生年份</span><input type="number" name="setupBirthYear" min="1900" max="${new Date().getFullYear()}" placeholder="选填"></label>
          <label class="field"><span>诊断</span><input type="text" name="setupDiagnosis" maxlength="80" placeholder="例如：Graves 病" list="setupDiagnosisOptions"><datalist id="setupDiagnosisOptions"><option value="Graves 病"><option value="毒性多结节性甲状腺肿"><option value="甲状腺自主高功能腺瘤"><option value="其他 / 未明确"></datalist></label>
          <label class="field"><span>确诊时间</span><input type="date" name="setupDiagnosedAt" max="${todayKey()}"></label>
        </div>
        <p class="onboarding-disclaimer">只有你填写的内容会被保存。之后可以在「个人与设置」中补充医院、医生等信息。</p>
      </form>`;
    openModal({
      title: '创建我的档案',
      eyebrow: '从空白开始',
      subtitle: '这一步会清空演示数据，开始记录只属于你的健康线索。',
      className: 'modal-narrow',
      body,
      footer: `<button type="button" class="btn btn-ghost" data-close-layer>先看看演示</button><button type="submit" form="profileSetupForm" class="btn btn-primary">${icon('arrow-right')}开始使用</button>`,
      initialFocus: 'input[name="setupName"]',
      onMount: (layer) => {
        const form = layer.querySelector('#profileSetupForm');
        form.addEventListener('input', () => hideFormError(form));
      }
    });
  }

  function saveProfileSetup(form) {
    const formData = new FormData(form);
    const name = String(formData.get('setupName') || '').trim();
    if (!name) return showFormError(form, '请填写一个称呼，或至少输入「我」。');
    const birthYearRaw = String(formData.get('setupBirthYear') || '').trim();
    if (birthYearRaw) {
      const year = Number(birthYearRaw);
      if (!Number.isInteger(year) || year < 1900 || year > new Date().getFullYear()) {
        return showFormError(form, '出生年份需要是 1900 年到今年的四位数字。');
      }
    }
    const diagnosedAt = String(formData.get('setupDiagnosedAt') || '');
    if (diagnosedAt && (!U.isValidDateKey(diagnosedAt) || diagnosedAt > todayKey())) {
      return showFormError(form, '确诊时间不能晚于今天。');
    }
    state = JK.data.createEmptyState({
      name,
      sex: String(formData.get('setupSex') || ''),
      birthYear: birthYearRaw,
      diagnosis: String(formData.get('setupDiagnosis') || '').trim(),
      diagnosedAt,
      hospital: '',
      doctor: '',
      summaryQuestions: ''
    });
    recordFilters = { query: '', onlyAbnormal: false };
    trendState = { indicator: 'TSH', days: 365 };
    const ok = persist(true);
    closeAllModals();
    goTo('overview');
    showToast(ok ? '档案已创建。从记录第一条化验开始吧。' : '档案已创建，但浏览器无法持久保存。请及时导出备份。', ok ? 'success' : 'warning', 5000);
  }

  function openSummaryQuestionsModal() {
    const content = state.profile.summaryQuestions || '';
    const body = `
      <form id="summaryQuestionsForm" class="modal-form" novalidate>
        <div class="form-error" hidden></div>
        <label class="field"><span>想和医生讨论的问题</span><textarea name="summaryQuestions" rows="7" maxlength="1200" placeholder="例如：&#10;最近 TSH 回升，现阶段治疗目标是什么？&#10;下次复查需要查哪些项目？">${esc(content)}</textarea></label>
        <p class="field-hint">每行一个问题，就诊摘要里会原样呈现。最多 1,200 字。</p>
      </form>`;
    openModal({
      title: '编辑就诊问题',
      eyebrow: '就诊摘要',
      subtitle: '把最重要的问题写下来，避免看诊时忘记。',
      className: 'modal-narrow',
      body,
      footer: `<button type="button" class="btn btn-ghost" data-close-layer>取消</button><button type="submit" form="summaryQuestionsForm" class="btn btn-primary">${icon('check')}保存问题</button>`,
      onMount: (layer) => {
        const form = layer.querySelector('#summaryQuestionsForm');
        form.addEventListener('input', () => hideFormError(form));
      }
    });
  }

  function saveSummaryQuestions(form) {
    const formData = new FormData(form);
    state.profile.summaryQuestions = String(formData.get('summaryQuestions') || '').trim();
    finishSave('就诊问题已保存。');
  }

  function openMoreSheet() {
    const layer = openModal({
      title: '更多功能',
      eyebrow: '蝶迹',
      className: 'modal-more',
      sheetClass: 'more-sheet',
      body: `
        <div class="more-grid">
          <a href="#/records" class="more-link"><span class="more-icon">${icon('records')}</span><div><strong>检查记录</strong><span>查看或编辑化验单</span></div>${icon('chevron-right')}</a>
          <a href="#/journey" class="more-link"><span class="more-icon">${icon('activity')}</span><div><strong>病程回顾</strong><span>对照化验、用药和病史</span></div>${icon('chevron-right')}</a>
          <a href="#/visits" class="more-link"><span class="more-icon">${icon('calendar')}</span><div><strong>复查与就诊</strong><span>准备下一次复查</span></div>${icon('chevron-right')}</a>
          <a href="#/summary" class="more-link"><span class="more-icon">${icon('file')}</span><div><strong>就诊摘要</strong><span>打印或复制沟通材料</span></div>${icon('chevron-right')}</a>
          <a href="#/learn" class="more-link"><span class="more-icon">${icon('book')}</span><div><strong>健康知识</strong><span>用药安全与常见问题</span></div>${icon('chevron-right')}</a>
          <a href="#/settings" class="more-link"><span class="more-icon">${icon('settings')}</span><div><strong>个人与设置</strong><span>档案、参考范围与备份</span></div>${icon('chevron-right')}</a>
        </div>
        <button type="button" class="more-daily-action" data-action="new-daily">${icon('activity')}<span>记录今日身体状态</span>${icon('arrow-right')}</button>
        <p class="more-privacy">${icon('lock')}${home?'仅在家庭网络同步':'所有数据仅保存在本机'} · 不是紧急医疗服务</p>`
    });
    layer.querySelectorAll('a[href^="#/"]').forEach((link) => {
      link.addEventListener('click', () => closeAllModals());
    });
    const dailyButton = layer.querySelector('[data-action="new-daily"]');
    if (dailyButton) dailyButton.addEventListener('click', () => closeModal(layer));
  }

  /* ------------------------------------------------------------------------
     EXPORT / IMPORT / ACTIONS
     ------------------------------------------------------------------------ */
  function downloadFile(filename, content, type) {
    const blob = new Blob([content], { type: type || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportJSON() {
    const payload = {
      format: 'jkc-backup',
      app: '蝶迹',
      version: 2,
      exportedAt: new Date().toISOString(),
      data: state
    };
    downloadFile(`蝶迹-完整备份-${todayKey()}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    showToast('完整备份已生成。请妥善保存这个文件。', 'success');
  }

  function exportRecovery() {
    const raw = JK.data.getRecoveryRaw();
    if (!raw) {
      showToast('没有找到可下载的恢复副本。', 'warning');
      return;
    }
    downloadFile(`蝶迹-无法读取的本地数据-${todayKey()}.json.txt`, raw, 'text/plain;charset=utf-8');
    showToast('恢复副本已下载，可交给技术人员排查或尝试修复。', 'success');
  }

  function csvCell(value) {
    let text = String(value === null || value === undefined ? '' : value);
    // Neutralise spreadsheet formulas when the CSV is opened in Excel.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function exportCSV() {
    const rows = [['检查日期', '医院', '医生', '指标', '结果', '单位', '参考下限', '参考上限', '状态', '备注']];
    M.sortedRecords(state, false).forEach((record) => {
      INDICATOR_ORDER.forEach((key) => {
        if (!M.getEntry(record, key)) return;
        const entry = M.getEntry(record, key);
        const value = (entry.op || '') + labInputText(entry.value);
        const ref = M.getReference(record, key);
        const status = M.entryStatus(record, key);
        rows.push([
          record.date, record.hospital || '', record.doctor || '', key, value, INDICATORS[key].unit,
          ref.upperOnly ? '' : labInputText(ref.low), (ref.highExclusive ? '<' : ref.upperOnly ? '≤' : '') + labInputText(ref.high),
          M.statusCopy(status, key), record.note || ''
        ]);
      });
    });
    const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
    downloadFile(`蝶迹-化验指标-${todayKey()}.csv`, csv, 'text/csv;charset=utf-8');
    showToast('化验指标已导出为 CSV。', 'success');
  }

  function replaceArchive(newState, message, undo = true) {
    if (home) return;
    if (!JK.data.saveState(newState)) {
      showToast('浏览器未能保存，已取消替换，原有记录仍保留。', 'error', 6500);
      return;
    }
    storageOK = true;
    lastImport = undo ? state : null;
    state = newState;
    recordFilters = { query:'', onlyAbnormal:false };
    trendState = { indicator:'TSH', days:365 };
    closeAllModals();
    goTo('overview');
    showToast(message, 'success', 4800);
  }

  async function handleImportFile(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('备份文件超过 5 MB，无法导入。');
      const text = await file.text();
      let parsed;
      try { parsed = JSON.parse(text.replace(/^\uFEFF/,'')); }
      catch (error) { throw new Error('JSON 文件无法解析，请确认文件没有损坏。'); }
      const raw = parsed && parsed.data ? parsed.data : parsed;
      const validation = JK.data.validateImportedState(raw);
      if (!validation.ok) throw new Error(validation.message);
      const normalized = validation.normalized;
      if (!normalized) throw new Error('备份数据无法读取。');
      const recordCount = normalized.records.length;
      for (const field of ['daily','medications','visits']) {
        if (raw[field] != null && (!Array.isArray(raw[field]) || raw[field].length !== normalized[field].length)) {
          throw new Error('个别用药、复查或每日记录无法完整读取。请检查备份，原有档案未改变。');
        }
      }
      const confirmed = await confirmDialog({
        title: '导入并覆盖当前数据？',
        eyebrow: normalized.meta.demo ? '导入演示数据' : '导入备份',
        message: `备份含 ${recordCount} 次检查、${normalized.medications.length} 段用药、${normalized.events.length} 条病史、${normalized.daily.length} 天状态、${normalized.visits.length} 次复查。导入后将替换当前档案。`,
        detail: '建议先单独备份。刷新或关闭页面前，可在设置中撤回最近一次导入。',
        confirmLabel: '确认导入'
      });
      if (confirmed) replaceArchive(normalized, `已导入 ${recordCount} 条检查记录。本页关闭前可在设置中撤回。`);
    } catch (error) {
      showToast(error.message || '导入失败，请检查文件格式。', 'error', 6000);
    } finally {
      input.value = '';
    }
  }

  function buildSummaryText() {
    const profile = state.profile;
    const latest = M.latestCoreRecord(state);
    const age = M.age(profile);
    const activeMeds = M.currentMedications(state);
    const dailySummary = buildDailySummary();
    const lines = [];
    lines.push('甲亢随访 · 就诊沟通摘要');
    lines.push(`生成时间：${U.formatDate(todayKey(), { year: true })}`);
    lines.push(`姓名：${profile.name || '未填写'}${profile.sex ? ' ｜ 性别：' + profile.sex : ''}${age ? ' ｜ 年龄：' + age + ' 岁' : ''}`);
    lines.push(`诊断：${profile.diagnosis || '未填写'}${profile.diagnosedAt ? ' ｜ 确诊：' + pageDateLabel(profile.diagnosedAt) : ''}`);
    if (profile.hospital || profile.doctor) lines.push(`随访医院 / 医生：${profile.hospital || '未填写'}${profile.doctor ? ' · ' + profile.doctor : ''}`);
    lines.push('');
    lines.push('【最近一次甲功】');
    if (latest) {
      lines.push(`${pageDateLabel(latest.date)}${latest.hospital ? ' · ' + latest.hospital : ''}`);
      PRIMARY_INDICATORS.forEach((key) => {
        if (!M.getEntry(latest, key)) return;
        const ref = M.getReference(latest, key);
        lines.push(`${key} ${U.formatEntry(M.getEntry(latest, key), key)} ${INDICATORS[key].unit}（参考 ${U.formatEntryRange(ref, key)}，${M.statusCopy(M.entryStatus(latest, key), key)}）`);
      });
    } else {
      lines.push('暂无记录');
    }
    lines.push('');
    const extras = additionalLabLines();
    if (extras.length) lines.push('【其他项目最近结果】', ...extras, '');
    const recent = recentCoreLabs();
    if (recent.length > 1) {
      lines.push('【近期甲功记录】');
      recent.forEach((record) => {
        const results = PRIMARY_INDICATORS.filter((key) => M.getEntry(record, key)).map((key) => {
          const entry = M.getEntry(record, key);
          return `${key} ${U.formatEntry(entry, key)} ${entry.unit}（参考 ${U.formatEntryRange(entry, key)}，${M.statusCopy(M.entryStatus(record, key), key)}）`;
        });
        lines.push(`${record.date} ${record.hospital || ''} · ${results.join(' ｜ ')}`);
      });
    }
    lines.push('');
    lines.push('【当前用药】');
    if (activeMeds.length) {
      activeMeds.forEach((med) => {
        lines.push(`${med.name}${med.brand ? '（' + med.brand + '）' : ''}：${med.amount || '剂量以医嘱为准'}，${(med.schedule || []).map((dose) => dose.time || '每日一次，时间未定').join(' / ') || '未安排打卡'}${med.instruction ? '，' + med.instruction : ''}`);
      });
    } else {
      lines.push('暂无记录');
    }
    lines.push('');
    lines.push('【近 30 天身体状态】');
    if (dailySummary.count) {
      lines.push(`静息心率均值：${dailySummary.avgHr || '—'}${dailySummary.avgHr ? ' bpm' : ''} ｜ 体重变化：${dailySummary.weightChange !== null ? (dailySummary.weightChange > 0 ? '+' : '') + dailySummary.weightChange.toFixed(1) + ' kg' : '—'} ｜ 打卡 ${dailySummary.count} 天`);
      lines.push(`主要感受：${dailySummary.symptoms.length ? dailySummary.symptoms.join('、') : '未记录具体症状'}`);
      if (dailySummary.flags.length) lines.push(`需要关注：${[...new Set(dailySummary.flags)].join('、')}`);
    } else {
      lines.push('近 30 天暂无状态记录');
    }
    lines.push('');
    lines.push('【病程与复查】', ...journey.summaryLines(), '');
    lines.push('【想和医生讨论的问题】');
    lines.push(profile.summaryQuestions || '暂无填写');
    lines.push('');
    lines.push('说明：本摘要由患者自行记录的数据自动生成，仅用于就诊沟通，不作为诊断或处方依据。检验结果请以原始报告为准。');
    return lines.join('\n');
  }

  async function copySummary() {
    const text = buildSummaryText();
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      showToast('摘要文字已复制。', 'success');
    } catch (error) {
      showToast('复制失败，请手动选择页面上的文字。', 'error');
    }
  }

  function printSummary() {
    const originalTitle = document.title;
    document.title = `蝶迹-就诊摘要-${todayKey()}`;
    const restore = () => {
      document.title = originalTitle;
      window.removeEventListener('afterprint', restore);
    };
    window.addEventListener('afterprint', restore);
    window.print();
    setTimeout(restore, 2000);
  }

  function removeMedicationLogs(medId) {
    Object.keys(state.medLogs || {}).forEach((dateKey) => {
      const day = state.medLogs[dateKey];
      if (!day) return;
      Object.keys(day).forEach((key) => {
        if (key.startsWith(`${medId}|`)) delete day[key];
      });
      if (!Object.keys(day).length) delete state.medLogs[dateKey];
    });
  }

  async function handleAction(action, trigger) {
    const id = trigger.getAttribute('data-id');
    if (home && ['clear-all','load-demo','start-fresh','import-json','undo-import','reset-local'].includes(action)) return;
    if (action.startsWith('journey-')) return journey.act(action, trigger);
    switch (action) {
      case 'home-metric':
        homeMetric = trigger.dataset.key;
        renderRoute({ preserveScroll: true, silent: true, animateCharts: false });
        appEl.querySelector('[data-action="home-metric"][aria-pressed="true"]')?.focus({preventScroll:true});
        break;
      case 'home-trend':
        trendState = { indicator: trigger.dataset.key, days: 0 };
        goTo('trends');
        break;
      case 'new-lab': openLabModal(); break;
      case 'edit-record':
        closeAllModals();
        openLabModal(id);
        break;
      case 'open-record':
        if (id) openRecordDetails(id);
        break;
      case 'delete-record': {
        const confirmed = await confirmDialog({
          title: '删除这条检查记录？',
          eyebrow: '删除',
          message: '删除后，这条记录中的指标将从趋势中移除。此操作无法自动撤销。',
          detail: '如需保留，请先取消并导出数据备份。',
          confirmLabel: '删除记录'
        });
        if (!confirmed) return;
        state.records = state.records.filter((record) => record.id !== id);
        finishSave('检查记录已删除。', { preserveScroll: true });
        break;
      }
      case 'new-daily': openDailyModal(trigger.dataset.date || todayKey()); break;
      case 'daily-history': openDailyHistory(); break;
      case 'filter-knowledge': updateKnowledge(trigger.dataset.category); break;
      case 'clear-knowledge': updateKnowledge('全部', true); break;
      case 'new-med': openMedicationModal(); break;
      case 'new-med-history': openMedicationModal(null, 'history'); break;
      case 'review-dose-day': reviewDoseDay(id); break;
      case 'adjust-med': openMedicationModal(id, 'adjust'); break;
      case 'edit-med':
        closeAllModals();
        openMedicationModal(id);
        break;
      case 'delete-med': {
        const med = state.medications.find((item) => item.id === id);
        if (!med) return;
        const confirmed = await confirmDialog({
          title: '删除这条用药记录？',
          eyebrow: '删除',
          message: `将删除「${med.name}」及其服药打卡记录，历史化验与每日状态不受影响。`,
          confirmLabel: '删除用药'
        });
        if (!confirmed) return;
        state.medications = state.medications.filter((item) => item.id !== id);
        removeMedicationLogs(id);
        finishSave('用药记录已删除。');
        break;
      }
      case 'toggle-med-active': {
        const med = state.medications.find((item) => item.id === id);
        if (!med || med.paused) return;
        if (med.active !== false) {
          const today = todayKey();
          const loggedToday = latestDoseLog(med) === today;
          const confirmed = await confirmDialog({
            title: loggedToday ? '记录明天起停用？' : '记录今天起停用？',
            eyebrow: '修改用药状态',
            message: loggedToday
              ? `「${med.name}」今天已有打卡记录。今天的清单与打卡将保留，明天起不再安排打卡。`
              : `「${med.name}」将移至用药时间线，以前的打卡记录仍可查看。`,
            detail: '仅用于登记医生已确认的安排。其他停用日期可在「编辑」中填写。',
            confirmLabel: '确认登记',
            danger: false
          });
          if (!confirmed) return;
          med.active = false;
          med.endDate = loggedToday ? U.dateKey(U.addDays(today, 1)) : today;
          finishSave('已记录停用日期。');
        } else if (med.endDate === todayKey()) {
          med.active = true;
          med.endDate = '';
          finishSave('已撤销今天的停用记录。');
        } else {
          openMedicationModal(id, 'resume');
        }
        break;
      }
      case 'toggle-dose': {
        const key = trigger.getAttribute('data-dose-key');
        if (!key) return;
        const date = todayKey();
        if (!M.dosesForDate(state, date).some((dose) => dose.key === key)) {
          renderRoute({ preserveScroll: true, silent: true });
          showToast('计划或日期已变更，请核对后重新打卡。', 'warning');
          return;
        }
        if (!state.medLogs) state.medLogs = {};
        if (!state.medLogs[date]) state.medLogs[date] = {};
        if (state.medLogs[date][key]) {
          delete state.medLogs[date][key];
          if (!Object.keys(state.medLogs[date]).length) delete state.medLogs[date];
        } else state.medLogs[date][key] = { at: new Date().toISOString() };
        finishInlineUpdate();
        break;
      }
      case 'toggle-prep': {
        const visitId = trigger.getAttribute('data-visit-id');
        const prepId = trigger.getAttribute('data-prep-id');
        const visit = state.visits.find((item) => item.id === visitId);
        const item = visit && (visit.prep || []).find((prep) => prep.id === prepId);
        if (!item) return;
        item.done = !item.done;
        finishInlineUpdate();
        break;
      }
      case 'new-visit': openVisitModal(); break;
      case 'edit-visit':
        closeAllModals();
        openVisitModal(id);
        break;
      case 'delete-visit': {
        const confirmed = await confirmDialog({
          title: '删除这次复查安排？',
          eyebrow: '删除',
          message: '这条复查安排和准备清单将被删除。已经记录的检查结果不会受到影响。',
          confirmLabel: '删除安排'
        });
        if (!confirmed) return;
        state.visits = state.visits.filter((visit) => visit.id !== id);
        finishSave('复查安排已删除。');
        break;
      }
      case 'set-indicator':
        trendState.indicator = trigger.getAttribute('data-key') || 'TSH';
        renderRoute({ preserveScroll: true, silent: true });
        break;
      case 'set-trend-range':
        trendState.days = Number(trigger.getAttribute('data-days')) || 0;
        renderRoute({ preserveScroll: true, silent: true });
        break;
      case 'filter-records':
        recordFilters.onlyAbnormal = trigger.getAttribute('data-mode') === 'abnormal';
        renderRoute({ preserveScroll: true, silent: true, animateCharts: false });
        break;
      case 'edit-summary-questions': openSummaryQuestionsModal(); break;
      case 'copy-summary': copySummary(); break;
      case 'print-summary': printSummary(); break;
      case 'export-json': exportJSON(); break;
      case 'export-csv': exportCSV(); break;
      case 'export-recovery': exportRecovery(); break;
      case 'import-json': {
        const input = document.getElementById('importFile');
        if (input) input.click();
        break;
      }
      case 'reset-ranges': {
        state.settings.ranges = JK.data.defaultRanges();
        persist(true);
        renderRoute({ preserveScroll: true, silent: true });
        showToast('参考范围已恢复为示例默认值。', 'success');
        break;
      }
      case 'reset-local':
      case 'undo-import': {
        const seed = action === 'reset-local';
        if (seed ? !embeddedProfile : !lastImport) break;
        const confirmed = await confirmDialog({
          title: seed ? '恢复首次档案？' : '撤回最近一次导入？',
          message: seed ? '这会恢复个人版文件内的初始档案。' : '这会恢复到上次导入前的全部记录。',
          detail: '替换后将丢失当前页面里的新修改，请先导出完整备份。', confirmLabel:'确认恢复'
        });
        if (confirmed) replaceArchive(seed ? JK.data.normalizeState(JSON.parse(embeddedProfile.textContent)) : lastImport, '档案已恢复。', false);
        break;
      }
      case 'load-demo': {
        const confirmed = await confirmDialog({
          title: '载入演示数据？',
          eyebrow: '演示模式',
          message: '这会覆盖当前浏览器中的所有档案与记录，并换成一套虚构的演示案例。',
          detail: '建议先导出备份。演示数据仅用于体验功能，不是真实患者信息。',
          confirmLabel: '载入演示数据',
          danger: false
        });
        if (!confirmed) return;
        lastImport = null;
        state = JK.data.buildDemoState();
        recordFilters = { query: '', onlyAbnormal: false };
        trendState = { indicator: 'TSH', days: 365 };
        const ok = persist(true);
        closeAllModals();
        goTo('overview');
        showToast(ok ? '已载入演示数据。' : '演示数据已载入内存，但浏览器无法写入本地存储。', ok ? 'success' : 'error');
        break;
      }
      case 'clear-all': {
        const confirmed = await confirmDialog({
          title: '清空所有数据？',
          eyebrow: '不可撤销',
          message: '将清空本浏览器中的档案、病史、检查、状态、用药和复查记录。' + (embeddedProfile ? '个人版 HTML 中的建档资料及已导出的备份不会删除。' : ''),
          detail: '包括可能存在的恢复副本。这个操作不能撤销，如需保留任何内容，请先取消并导出备份。',
          confirmLabel: '确认清空'
        });
        if (!confirmed) return;
        lastImport = null;
        JK.data.clearRecovery();
        state = JK.data.createEmptyState({});
        recordFilters = { query: '', onlyAbnormal: false };
        trendState = { indicator: 'TSH', days: 365 };
        const ok = persist(true);
        closeAllModals();
        goTo('overview');
        if (ok && pages) {
          try { await pages.forgetBackup(); }
          catch { showToast('已清空当前档案，但未能删除配对前副本，请核对浏览器存储。','warning',7000); break; }
        }
        showToast(ok ? '本机数据已清空。' : '界面已清空，但浏览器拒绝写入本地存储，请检查浏览器设置。', ok ? 'success' : 'error');
        break;
      }
      case 'start-fresh': openStartFreshModal(); break;
      case 'open-more': openMoreSheet(); break;
      default:
        console.warn('未处理的 action:', action);
    }
  }

  /* ------------------------------------------------------------------------
     FORM HANDLING
     ------------------------------------------------------------------------ */
  async function handleSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (!form.id) return;
    if (!['labForm', 'dailyForm', 'medForm', 'visitForm', 'profileForm', 'rangesForm', 'profileSetupForm', 'summaryQuestionsForm'].includes(form.id)) return;
    event.preventDefault();
    hideFormError(form);
    switch (form.id) {
      case 'labForm': saveLabForm(form); break;
      case 'dailyForm': saveDailyForm(form); break;
      case 'medForm': saveMedicationForm(form); break;
      case 'visitForm': saveVisitForm(form); break;
      case 'profileSetupForm': saveProfileSetup(form); break;
      case 'summaryQuestionsForm': saveSummaryQuestions(form); break;
      case 'profileForm': {
        const data = new FormData(form);
        const birthYear = String(data.get('profileBirthYear') || '').trim();
        if (birthYear) {
          const y = Number(birthYear);
          if (!Number.isInteger(y) || y < 1900 || y > new Date().getFullYear()) {
            return showFormError(form, '出生年份需要是 1900 年到今年的四位数字。');
          }
        }
        const diagnosedAt = String(data.get('profileDiagnosedAt') || '');
        if (diagnosedAt && (!U.isValidDateKey(diagnosedAt) || diagnosedAt > todayKey())) {
          return showFormError(form, '确诊时间不能晚于今天。');
        }
        state.profile = Object.assign({}, state.profile, {
          name: String(data.get('profileName') || '').trim(),
          sex: String(data.get('profileSex') || ''),
          birthYear,
          diagnosedAt,
          diagnosis: String(data.get('profileDiagnosis') || '').trim(),
          hospital: String(data.get('profileHospital') || '').trim(),
          doctor: String(data.get('profileDoctor') || '').trim()
        });
        const ok = persist(true);
        renderRoute({ preserveScroll: true, silent: true });
        showToast(ok ? '档案已保存。' : '档案已更新，但无法写入本地存储。', ok ? 'success' : 'error');
        break;
      }
      case 'rangesForm': {
        const data = new FormData(form);
        const ranges = {};
        for (const key of INDICATOR_ORDER) {
          const low = parseNumberInput(data.get(`range_${key}_low`));
          const high = parseNumberInput(data.get(`range_${key}_high`));
          if (!Number.isFinite(low) || !Number.isFinite(high)) {
            return showFormError(form, `${key} 的参考范围需要填写有效数字。`);
          }
          if (low < 0 || high < 0 || low >= high) {
            return showFormError(form, `${key} 的参考范围下限应小于上限，且不能为负数。`);
          }
          ranges[key] = { low, high };
        }
        state.settings.ranges = ranges;
        const ok = persist(true);
        renderRoute({ preserveScroll: true, silent: true });
        showToast(ok ? '默认参考范围已保存。已有记录不受影响。' : '无法保存参考范围，请检查浏览器设置。', ok ? 'success' : 'error');
        break;
      }
      default: break;
    }
  }

  /* ------------------------------------------------------------------------
     INPUT / EVENT BINDING
     ------------------------------------------------------------------------ */
  function updateRecordListUI() {
    const list = document.getElementById('recordList');
    if (!list) return;
    list.innerHTML = renderRecordList();
    const countText = document.getElementById('recordCountText');
    if (countText) countText.textContent = `${M.sortedRecords(state, false).filter(recordMatches).length} 条记录`;
  }

  document.addEventListener('click', (event) => {
    const closeTrigger = event.target.closest('[data-close-layer]');
    if (closeTrigger) {
      const layer = closeTrigger.closest('.modal-layer');
      if (layer) closeModal(layer);
      return;
    }
    const actionTrigger = event.target.closest('[data-action]');
    if (actionTrigger) {
      event.preventDefault();
      handleAction(actionTrigger.getAttribute('data-action'), actionTrigger);
      return;
    }
    const modalLink = event.target.closest('.modal-layer a[href^="#/"]');
    if (modalLink) closeAllModals();
  });

  document.addEventListener('submit', handleSubmit);

  document.addEventListener('input', (event) => {
    if (event.target.id === 'wbSearch') {
      updateKnowledge();
      return;
    }
    if (event.target.id === 'recordSearch') {
      recordFilters.query = event.target.value;
      updateRecordListUI();
      return;
    }
    const labForm = event.target.closest('#labForm');
    if (labForm) {
      hideFormError(labForm);
      const row = event.target.closest('[data-lab-row]');
      if (row) updateLabRowStatus(row);
    }
  });

  document.addEventListener('change', (event) => {
    if (event.target.id === 'indicatorSelect') {
      const value = event.target.value;
      if (value) {
        trendState.indicator = value;
        renderRoute({ preserveScroll: true, silent: true });
      }
    }
    if (event.target.id === 'importFile') {
      handleImportFile(event.target);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (!modalStack.length) return;
    const top = modalStack[modalStack.length - 1].layer;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal(top);
      return;
    }
    if (event.key === 'Tab') {
      const focusables = Array.from(top.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  window.addEventListener('hashchange', () => {
    if (modalStack.length) closeAllModals();
    renderRoute();
  });

  function updateDay() {
    if (renderedDay && todayKey() !== renderedDay && !modalStack.length && !document.hidden &&
        ['overview','medications','visits','summary'].includes(currentRoute)) {
      renderRoute({preserveScroll:true,silent:true,animateCharts:false});
    }
  }
  document.addEventListener('visibilitychange', updateDay);
  window.addEventListener('focus', updateDay);
  window.setInterval(updateDay, 60000);

  window.addEventListener('beforeprint', () => {
    // Charts are already rendered as SVG; printing needs no recalculation.
  });

  // Add-to-home-screen and offline capability are useful on phones and on a
  // deployed HTTPS site. Skipped silently for file:// and unsupported browsers.
  function registerServiceWorker() {
    if (embeddedProfile || !('serviceWorker' in navigator) || window.location.protocol === 'file:') return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Offline support is an enhancement; the app still works without it.
      });
    });
  }

  // Keyboard support for details-summary cards is native; no extra JS needed.

  /* ------------------------------------------------------------------------
     INITIALISE
     ------------------------------------------------------------------------ */
  if (home || pages) {
    (home || pages).bind({
      read: () => state,
      busy: () => modalStack.length > 0 || !!appEl.querySelector('form[data-unsaved]') || !!document.querySelector('dialog[open]'),
      receive: snapshot => {
        state = snapshot;
        storageOK = true;
        renderRoute({silent:true,preserveScroll:true,animateCharts:false});
      },
      backup: exportJSON
    });
    appEl.addEventListener('input',e=>{
      const form=e.target.closest('#profileForm,#rangesForm');
      if (form) form.dataset.unsaved = 'true';
    });
  }
  if (!JK.home) registerServiceWorker();
  if (!window.location.hash) {
    try { window.history.replaceState(null, '', '#/overview'); }
    catch (error) { window.location.hash = '#/overview'; }
  }
  renderRoute({ initial: true });
  if (!storageOK) {
    setTimeout(() => showToast('当前浏览器禁用了本地存储。数据可能无法保留，请先导出备份或更换浏览器设置。', 'warning', 8000), 700);
  } else if (initialLoadIssue && initialLoadIssue.type === 'corrupt') {
    setTimeout(() => showToast('本地记录读取失败。原始数据已在「个人与设置 → 数据与备份」中保留，可下载恢复副本。', 'error', 9000), 800);
  }

})();
