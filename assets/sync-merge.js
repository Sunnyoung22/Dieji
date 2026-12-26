/* Three-way merge of normalized, JSON-serializable snapshots. No I/O. */
(function () {
  'use strict';

  const own = (obj, key) => obj != null && Object.prototype.hasOwnProperty.call(obj, key);
  const get = (obj, key) => own(obj, key) ? obj[key] : undefined;
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const safe = (key) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
  const part = (key) => key.replace(/~/g, '~0').replace(/\//g, '~1');
  const keys = (...maps) => [...new Set(maps.flatMap((map) => Object.keys(map || {})))].filter(safe).sort();

  // Never write user-controlled keys via obj[key] on the prototype chain.
  // Detaching the result also keeps later edits from mutating the sync baseline.
  function copy(value) {
    if (Array.isArray(value)) return value.map(copy);
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.keys(value).filter(safe).map((key) => [key, copy(value[key])]));
  }

  function same(a, b) {
    if (a === b) return true;
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
    if (!isObject(a) || !isObject(b)) return false;
    const names = Object.keys(a);
    return names.length === Object.keys(b).length && names.every((key) => own(b, key) && same(a[key], b[key]));
  }

  function without(obj, omit) {
    return Object.fromEntries(Object.keys(obj || {}).filter((k) => safe(k) && !omit.includes(k)).map((k) => [k, obj[k]]));
  }

  const timestamps = ['createdAt', 'updatedAt'];
  function equal(a, b) {
    if (a === b) return true;
    if (!isObject(a) || !isObject(b)) return same(a, b);
    // This exception applies to the state header only. Timestamps on a lab,
    // a daily entry, or an individual dose are part of that observation.
    return same(without(a, ['meta']), without(b, ['meta'])) &&
      same(without(a.meta, timestamps), without(b.meta, timestamps));
  }

  function indexBy(rows, field, name) {
    if (!Array.isArray(rows)) throw new TypeError(name + ' 应为数组。');
    const map = new Map();
    for (const item of rows) {
      const id = get(item, field);
      if (typeof id !== 'string' || !id || map.has(id)) {
        throw new TypeError(name + ' 的记录标识缺失或重复。请先核对备份。');
      }
      map.set(id, item);
    }
    return map;
  }

  function divergent(base, a, b) {
    return !same(a, b) && !same(a, base) && !same(b, base);
  }

  function earlierCheckIn(a, b) {
    if (!isObject(a) || !isObject(b) || !same(without(a, ['at']), without(b, ['at']))) return;
    if (![a.at, b.at].every((v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v) &&
      Number.isFinite(Date.parse(v)))) return;
    return Date.parse(a.at) < Date.parse(b.at) || (Date.parse(a.at) === Date.parse(b.at) && a.at < b.at) ? a : b;
  }

  // Mirrors medicationAppliesOn / dosesForDate. A changed name, dose, or
  // eligibility must not silently reassign a new check-in to another regimen.
  function doseSignature(meds, date, key) {
    const pos = key.lastIndexOf('|');
    if (pos < 0) return null;
    const med = meds.get(key.slice(0, pos));
    if (!med || med.paused || (med.startDate && date < med.startDate) ||
        (med.active === false && (!med.endDate || date >= med.endDate))) return null;
    const dose = (med.schedule || []).find((d) => d.time === key.slice(pos + 1));
    return dose ? [med.name, med.brand, med.amount, dose.amount || med.amount] : null;
  }

  function logObject(rows, valueOf) {
    const days = new Map();
    for (const row of rows) {
      const value = valueOf(row);
      if (value === undefined) continue;
      if (!days.has(row.date)) days.set(row.date, []);
      days.get(row.date).push([row.dose, value]);
    }
    return Object.fromEntries([...days].map(([day, entries]) => [day, Object.fromEntries(entries)]));
  }

  function merge(base, local, remote, resolutions = {}) {
    const sources = [base ?? {}, local, remote];
    if (!sources.every(isObject)) throw new TypeError('合并需要有效的本机和家庭数据。');
    const conflicts = [];

    function choose(key, label, a, b) {
      const selection = get(resolutions, key);
      if (selection === 'remote') return 'remote';
      if (selection !== 'local') conflicts.push({ key, label, local: a ?? null, remote: b ?? null });
      return 'local';
    }

    function pick(key, label, original, a, b, checkIn = false) {
      if (same(a, b) || same(b, original)) return a;
      if (same(a, original)) return b;
      if (checkIn) {
        const earlier = earlierCheckIn(a, b);
        if (earlier) return earlier;
      }
      return choose(key, label, a, b) === 'remote' ? b : a;
    }

    function fields(maps, prefix, label, skip = []) {
      const result = [];
      for (const name of keys(...maps)) {
        if (skip.includes(name)) continue;
        const value = pick(prefix + part(name), label + name, ...maps.map((obj) => get(obj, name)));
        if (value !== undefined) result.push([name, value]);
      }
      return Object.fromEntries(result);
    }

    function collection(name, idField, label) {
      const arrays = sources.map((source) => get(source, name) ?? []);
      const [original, a, b] = arrays.map((rows) => indexBy(rows, idField, name));
      // Preserve the unique changed side's order when there is one. When
      // both changed, append concurrent additions in the same order on both peers.
      if (same(arrays[1], arrays[2]) || same(arrays[2], arrays[0])) return arrays[1];
      if (same(arrays[1], arrays[0])) return arrays[2];
      const additions = [...new Set([...a.keys(), ...b.keys()])].filter((id) => !original.has(id)).sort();
      const result = [];
      for (const id of [...original.keys(), ...additions]) {
        const before = original.get(id), left = a.get(id), right = b.get(id);
        const date = (before || left || right).date;
        const title = label + (date ? ' · ' + date : '');
        const item = pick(name + '/' + part(id), title, before, left, right);
        if (item !== undefined) result.push(item);
      }
      return result;
    }

    const known = ['meta', 'profile', 'records', 'events', 'visits', 'daily', 'medications', 'medLogs', 'settings'];
    const state = fields(sources, '', '档案字段 · ', known);
    const metas = sources.map((source) => source.meta || {});
    state.meta = fields(metas, 'meta/', '档案标记 · ', timestamps);
    for (const key of timestamps) {
      const value = get(metas[2], key) ?? get(metas[1], key) ?? get(metas[0], key);
      if (value !== undefined) state.meta[key] = value;
    }
    state.profile = pick('profile', '个人档案与就诊问题', ...sources.map((source) => source.profile ?? {}));
    const settings = sources.map((source) => source.settings || {});
    state.settings = fields(settings, 'settings/', '设置 · ', ['ranges']);
    state.settings.ranges = fields(settings.map((item) => item.ranges || {}), 'settings/ranges/', '参考范围 · ');
    state.records = collection('records', 'id', '检查记录');
    state.events = collection('events', 'id', '病程记录');
    state.visits = collection('visits', 'id', '复查安排');
    state.daily = collection('daily', 'date', '身体状态');

    // Keep the entire prescription history atomic. Check-ins normally merge
    // per day and dose, even if the other device changed a different plan.
    const plans = sources.map((source) => source.medications ?? []);
    const [, localMeds, remoteMeds] = plans.map((plan) => indexBy(plan, 'id', '用药方案'));
    const logs = sources.map((source) => source.medLogs || {});
    const planConflict = divergent(...plans);
    const localPlanChanged = !same(plans[0], plans[1]);
    const remotePlanChanged = !same(plans[0], plans[2]);
    const rows = [];
    for (const date of keys(...logs)) {
      const days = logs.map((log) => get(log, date) || {});
      for (const dose of keys(...days)) {
        const [before, a, b] = days.map((day) => get(day, dose));
        const related = (planConflict || (localPlanChanged && !same(before, b)) ||
          (remotePlanChanged && !same(before, a))) &&
          !same(doseSignature(localMeds, date, dose), doseSignature(remoteMeds, date, dose));
        rows.push({ date, dose, before, a, b, related });
      }
    }
    const affected = rows.filter((row) => row.related);
    let planChoice;
    if (affected.length) {
      // A prescription change may hide a concurrent log or change its dose.
      // Show the affected logs in the same choice, never purge unrelated logs.
      const side = (index, field) => ({
        medications: plans[index], medLogs: logObject(affected, (row) => row[field])
      });
      planChoice = choose('medications', `用药方案与 ${affected.length} 次关联打卡`, side(1, 'a'), side(2, 'b'));
      state.medications = planChoice === 'remote' ? plans[2] : plans[1];
    } else {
      state.medications = pick('medications', '用药方案与调量历史', ...plans);
    }
    state.medLogs = logObject(rows, ({ date, dose, before, a, b, related }) => {
      if (related) return planChoice === 'remote' ? b : a;
      const time = dose.slice(dose.lastIndexOf('|') + 1);
      return pick(`medLogs/${part(date)}/${part(dose)}`, `服药打卡 · ${date} ${time || '未指定时间'}`, before, a, b, true);
    });
    return { state: copy(state), conflicts: copy(conflicts) };
  }

  const api = Object.freeze({ merge, equal });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.DiejiMerge = api;
})();
