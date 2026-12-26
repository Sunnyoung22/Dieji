/* First pairing has no common revision. Never interpret absence as deletion.
   Inputs are JSON snapshots normalized by JK.data. This module performs no I/O. */
(function () {
  'use strict';

  const commonJS = typeof module !== 'undefined' && module.exports;
  const core = commonJS ? require('./sync-merge.js') : globalThis.DiejiMerge;
  const own = (obj, key) => obj != null && Object.prototype.hasOwnProperty.call(obj, key);
  const safe = (key) => !['__proto__', 'prototype', 'constructor'].includes(key);
  const entries = (obj) => Object.entries(obj || {}).filter(([key]) => safe(key));
  const part = (key) => String(key).replace(/~/g, '~0').replace(/\//g, '~1');
  const same = (a, b) => core.equal({ item: a }, { item: b });
  const blank = (v) => v == null || (typeof v === 'string' && !v.trim());
  const fields = { records: '检查记录', events: '病程记录', visits: '复查安排', daily: '身体状态' };
  const profileLabels = {
    name: '姓名', sex: '性别', birthYear: '出生年份', diagnosedAt: '确诊日期', diagnosis: '诊断',
    doctor: '随访医生', hospital: '随访医院', summaryQuestions: '就诊问题'
  };
  const arrays = [...Object.keys(fields), 'medications'];

  function copy(value) {
    if (Array.isArray(value)) return value.map(copy);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(entries(value).map(([key, item]) => [key, copy(item)]));
  }

  function logCount(state) {
    return entries(state.medLogs).reduce((sum, [, doses]) => sum + entries(doses).length, 0);
  }

  function empty(state) {
    return !arrays.some((k) => state[k]?.length) && !logCount(state)
      && entries(state.profile).every(([, value]) => blank(value));
  }

  function check(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new TypeError('缺少有效档案。');
    const demoId = /^demo_(?:lab|med|visit|daily|event)_/;
    for (const key of arrays) {
      const rows = state[key] ?? [];
      if (!Array.isArray(rows)) throw new TypeError('请先核对档案格式。');
      const ids = new Set();
      for (const row of rows) {
        if (demoId.test(row.id)) throw new TypeError('档案中混有演示记录，请先导出备份并核对。');
        if (row.id && ids.has(row.id)) throw new TypeError('同一份档案中有重复标识，请先导出备份并核对。');
        if (row.id) ids.add(row.id);
      }
    }
    for (const [, doses] of entries(state.medLogs)) {
      if (entries(doses).some(([key]) => demoId.test(key))) throw new TypeError('档案中混有演示打卡，请先核对。');
    }
  }

  // Match by identity even when a date was edited. Independent imports may
  // give the same observation different IDs, so also link by clinical keys.
  function signatures(kind, row) {
    const keys = row.id ? [['id', row.id]] : [];
    if (kind === 'records') {
      for (const key of Object.keys(row.panel || {})) keys.push(['lab', row.date, key]);
    }
    if (kind === 'daily') keys.push(['day', row.date]);
    if (kind === 'events') keys.push(['event', row.date, row.title]);
    if (kind === 'visits') keys.push(['visit', row.date, row.type || '', row.time || '']);
    return keys.map((key) => JSON.stringify(key));
  }

  function groups(kind, local, remote) {
    // A combined panel can bridge several individually entered reports.
    // Group that entire intersection before deciding, independent of order.
    const items = [...remote, ...local];
    const parent = items.map((_, index) => index);
    const seen = new Map();
    function find(i) {
      while (i !== parent[i]) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    }
    items.forEach((item, i) => {
      for (const key of signatures(kind, item)) {
        if (seen.has(key)) parent[find(i)] = find(seen.get(key));
        else seen.set(key, i);
      }
    });
    const result = new Map();
    items.forEach((item, i) => {
      const root = find(i);
      if (!result.has(root)) result.set(root, { local: [], remote: [] });
      result.get(root)[i < remote.length ? 'remote' : 'local'].push(item);
    });
    return result.values();
  }

  // Preserve printed comparison signs, range semantics, units and all other
  // measurement attributes. Only fill deterministic v1 representation defaults.
  function reading(key, entry) {
    const antibody = ['TRAb', 'TPOAb', 'TgAb'].includes(key);
    const upperOnly = entry.upperOnly ?? (antibody && entry.low === 0 && entry.highExclusive !== false);
    return { ...entry, op: entry.op || '', upperOnly, highExclusive: entry.highExclusive ?? upperOnly };
  }

  function body(kind, item) {
    const { id, createdAt, ...result } = item;
    if (kind === 'records') {
      result.panel = Object.fromEntries(entries(item.panel).map(([key, value]) => [key, reading(key, value)]));
    }
    if (kind === 'visits' && result.prep) {
      result.prep = result.prep.map(({ id: prepId, ...task }) => task);
    }
    return result;
  }

  function equivalentLists(kind, local, remote) {
    if (local.length !== remote.length) return false;
    const remaining = local.map((row) => body(kind, row));
    for (const row of remote) {
      const right = body(kind, row);
      const i = remaining.findIndex((left) => same(left, right));
      if (i === -1) return false;
      remaining.splice(i, 1);
    }
    return true;
  }

  function combine(kind, local, remote) {
    // Repeated same-day measurements within either source may be intentional.
    // Never discard one based only on a matching number.
    if (local.length > 1 || remote.length > 1) {
      if (equivalentLists(kind, local, remote)) return remote;
      if (kind !== 'records') return null;
      for (const rows of [local, remote]) {
        const tests = rows.flatMap((item) => Object.keys(item.panel));
        if (tests.length !== new Set(tests).size) return null;
      }
    }
    const rows = [...remote, ...local];
    const out = { ...rows[0] };
    if (kind === 'records') out.panel = { ...out.panel };
    for (const row of rows.slice(1)) {
      if (row.date !== out.date) return null;
      for (const [key, value] of entries(row)) {
        if (key === 'id' || key === 'createdAt') continue;
        if (kind === 'records' && key === 'panel') {
          for (const [metric, entry] of entries(value)) {
            if (!own(out.panel, metric)) out.panel[metric] = entry;
            else if (!same(reading(metric, out.panel[metric]), reading(metric, entry))) return null;
          }
          continue;
        }
        if (blank(out[key])) out[key] = value;
        else if (!blank(value) && !same(out[key], value)) {
          // A checklist imported twice can have different generated task IDs.
          if (kind === 'visits' && key === 'prep' && same(body(kind, out).prep, body(kind, row).prep)) continue;
          return null;
        }
      }
    }
    return [out];
  }

  function merge(local, remote, resolutions = {}) {
    check(remote);
    if (remote.meta?.demo === true) throw new TypeError('家庭主档不能使用演示数据。');
    if (local == null || local.meta?.demo === true) return { state: copy(remote), conflicts: [] };
    check(local);
    if (empty(local)) return { state: copy(remote), conflicts: [] };
    const a = copy(local), b = copy(remote);
    const conflicts = [];
    function choose(key, label, left, right) {
      const selected = own(resolutions, key) ? resolutions[key] : null;
      if (selected === 'remote') return right;
      if (selected !== 'local') conflicts.push({ key, label, local: copy(left), remote: copy(right) });
      return left;
    }

    const profile = { ...b.profile };
    for (const [key, left] of entries(a.profile)) {
      const right = own(profile, key) ? profile[key] : undefined;
      if (blank(right)) profile[key] = left;
      else if (!blank(left) && !same(left, right)) {
        profile[key] = choose('profile/' + part(key), '个人档案 · ' + (own(profileLabels, key) ? profileLabels[key] : key), left, right);
      }
    }

    // A medication ID and its schedule determine what a check-in means.
    // With two different histories there is no safe mapping between dose IDs.
    const bundle = (s) => ({ medications: s.medications || [], medLogs: s.medLogs || {} });
    const plans = (s) => [...(s.medications || [])].sort((x, y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
    const identical = same(plans(a), plans(b));
    const countA = logCount(a), countB = logCount(b);
    let chosen;
    if (!identical && (a.medications?.length || countA) && (b.medications?.length || countB)) {
      const label = `用药方案及打卡需整组选择（本机 ${countA} 次，家庭 ${countB} 次）。未选一方不会合入，请先导出备份。`;
      chosen = choose('medications', label, bundle(a), bundle(b));
    }

    // Reuse the ordinary three-way merge for independent dose check-ins,
    // reference settings and any new top-level fields. There is no deletion
    // history on first pairing, so the common baseline here is empty.
    function remaining(source) {
      const regimen = chosen || bundle(source);
      return {
        ...source, ...regimen, version: b.version ?? a.version,
        medications: identical ? (b.medications || []) : regimen.medications,
        meta: { ...source.meta, demo: false }, profile: {},
        records: [], daily: [], events: [], visits: []
      };
    }
    const result = core.merge({}, remaining(a), remaining(b), resolutions);
    const state = result.state;
    state.profile = profile;
    for (const [kind, title] of Object.entries(fields)) {
      const merged = [];
      for (const group of groups(kind, a[kind] || [], b[kind] || [])) {
        const left = group.local, right = group.remote;
        if (!left.length || !right.length) {
          merged.push(...left, ...right);
          continue;
        }
        const matched = combine(kind, left, right);
        if (matched) {
          merged.push(...matched);
          continue;
        }
        const id = kind === 'daily' ? left[0].date : left[0].id || left[0].date;
        const days = [...new Set([...left, ...right].map((row) => row.date))].sort();
        const multiple = left.length > 1 || right.length > 1;
        const label = title + ' · ' + days.join(' / ') + (multiple ? '（重叠的记录需整组选择）' : '（内容不一致）');
        const selected = choose(kind + '/' + part(id), label,
          multiple ? left : left[0], multiple ? right : right[0]);
        if (multiple) merged.push(...selected);
        else merged.push(selected);
      }
      state[kind] = merged;
    }
    return { state, conflicts: [...conflicts, ...result.conflicts] };
  }

  const api = Object.freeze({ merge });
  if (commonJS) module.exports = api;
  else globalThis.DiejiFirst = api;
})();
