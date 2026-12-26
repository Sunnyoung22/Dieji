/* 病程回顾。将检查与处方分开展示，所有页面使用同一份原始记录。 */
(function (JK) {
  'use strict';
  const M = JK.model, U = JK.utils, C = JK.const;
  const groups = { all: '全部', lab: '化验', med: '用药', note: '病史与影像', visit: '复查' };
  const types = ['就诊', '影像', '不良反应', '用药补充', '症状', '其他'];
  const byDate = (a,b) => b.date.localeCompare(a.date);
  JK.makeJourney = function ({read, esc, icon, button, pageHead, openModal, confirmDialog, showFormError, finishSave, showToast, downloadFile, refresh}) {
    let filter = 'all';
    let ascending = false;

    function plan(m) {
      return (m.brand || m.name) + ' ' + (m.paused ? '暂停' : m.amount || '剂量未填');
    }
    function atTest(date) {
      const state = read();
      const changed = state.medications.some(m => m.startDate === date || m.endDate === date);
      const meds = M.currentMedications(state,date).filter(m => m.startDate && m.startDate !== date);
      const paused = state.medications.filter(m=>m.paused && m.startDate && m.startDate < date && (!m.endDate || m.endDate > date));
      const text = [...meds, ...paused].map(plan);
      if (changed) text.push('当日有调整，需核对采血与用药先后');
      return text.length ? '同期计划 · ' + text.join('，') : '';
    }

    function rows() {
      const s = read();
      const labs = M.sortedRecords(s,false).map(r=>{
        const keys = C.INDICATOR_ORDER.filter(k => M.getEntry(r,k));
        const measurements = keys.map(k=>{
          const value = M.getEntry(r,k), status = M.entryStatus(r,k);
          const arrow = {high:'↑', low:'↓', unknown:'?'}[status] || '';
          return `<span title="${esc(C.INDICATORS[k].unit+' · 参考 '+U.formatEntryRange(value,k))}">${k} <b class="ink-${M.statusTone(status)}">${esc(U.formatEntry(value,k))} ${arrow}</b></span>`;
        }).join('');
        return {group:'lab',date:r.date, action:'open-record',id:r.id, title:r.hospital || '检查报告', note:[atTest(r.date), r.note].filter(Boolean).join('\n'), measurements};
      });
      const meds = s.medications.filter(m=>m.startDate).map(m=>({
        group:'med',date:m.startDate,id:m.id,action:'edit-med',title:plan(m),
        note:[m.endDate?'至 '+U.dateKey(U.addDays(m.endDate,-1)):m.active?'持续中':'',m.instruction,m.note].filter(Boolean).join(' · ')
      }));
      const notes = s.events.map(e=>({group:'note',date:e.date, id:e.id, kind:e.type, action:'journey-edit', title:e.title,note:[e.hospital,e.note].filter(Boolean).join(' · ')}));
      const visits = s.visits.map(v=>({group:'visit',date:v.date,id:v.id, action:'edit-visit',title:v.type || '复查安排',
        note:[v.time,v.hospital,v.purpose,v.notes].filter(Boolean).join(' · ')}));
      return [...labs,...meds,...notes,...visits].sort(byDate);
    }
    function render() {
      const all = rows(), list = all.filter(r=>filter==='all'||r.group===filter);
      if (ascending) list.reverse();
      let date = '';
      const markup = list.map(r=>{
        const newDay = date !== r.date;
        date = r.date;
        return `<div class="path-line ${newDay?'new-day':''}">
          <time datetime="${r.date}">${newDay?r.date:''}</time>
          <button type="button" class="path-event path-${r.group}" data-action="${r.action}" data-id="${esc(r.id)}">
            <span class="path-type">${esc(r.kind || groups[r.group])}</span><span class="path-main">
            <strong>${esc(r.title)}</strong>
            ${r.measurements ? `<span class="path-numbers">${r.measurements}</span>`:''}
            ${r.note ? `<span class="path-note">${esc(r.note)}</span>`:''}</span>${icon(r.group==='lab'?'chevron-right':'edit')}
          </button></div>`;
      }).join('');
      return `<div class="page journey-page">${pageHead({
        eyebrow:'随访档案',
        title:'病程回顾',
        subtitle:'对照采血、用药、影像和复查日期。同期计划来自用药记录，实际服用情况以本人确认为准。',
        actions:`<a class="btn btn-secondary" href="#/summary">${icon('file')}就诊摘要</a>${button('journey-new','记录病史',{icon:'plus',variant:'primary'})}`
      })}
        <section class="card path-panel">
          <div class="path-bar"><div role="group" aria-label="按记录类型筛选">
            ${Object.entries(groups).map(([k,v])=>`<button type="button" data-action="journey-filter" data-filter="${k}" aria-pressed="${filter===k}">${v} <small>${k==='all'?all.length:all.filter(x=>x.group===k).length}</small></button>`).join('')}
          </div><button type="button" data-action="journey-order">${icon(ascending?'arrow-up':'arrow-down')}${ascending?'从早到晚':'最新在前'}</button></div>
          ${markup || '<p class="path-none">这里暂无记录。可添加病史，或在对应页面登记化验、用药和复查。</p>'}
        </section></div>`;
    }
    function openEvent(id) {
      const data = read().events.find(e=>e.id===id) || {date:U.todayKey(),type:types[0]};
      const allowed = [...new Set([...types, data.type].filter(Boolean))];
      const layer = openModal({
        title:id?'编辑病史':'记录病史',eyebrow:'病程回顾',className:'modal-narrow',
        body:`<form class="modal-form" id="journeyForm">
          <div class="form-error" hidden></div>
          <div class="path-fields">
            <label class="field"><span>发生日期</span><input required type="date" name="date" max="${U.todayKey()}" value="${esc(data.date)}"></label>
            <label class="field"><span>类型</span><select name="type">${allowed.map(t=>`<option ${t===data.type?'selected':''}>${esc(t)}</option>`).join('')}</select></label>
          </div>
          <label class="field"><span>标题</span><input required maxlength="80" name="title" value="${esc(data.title || '')}" placeholder="例如 甲状腺彩超"></label>
          <label class="field"><span>医院（选填）</span><input maxlength="80" name="hospital" value="${esc(data.hospital || '')}"></label>
          <label class="field"><span>详细记录</span><textarea name="note" rows="5" maxlength="1500" placeholder="检查结论、症状、处理经过或医生意见">${esc(data.note || '')}</textarea></label>
          <p class="field-hint">病史备注不会更改用药计划。剂量调整请在用药页记录。</p>
        </form>`,
        footer:`${id?button('journey-delete','删除',{id,variant:'ghost',icon:'trash'}):''}<button type="button" class="btn btn-secondary" data-close-layer>取消</button><button type="submit" class="btn btn-primary" form="journeyForm">保存病史</button>`
      });
      const form = layer.querySelector('form');
      form.addEventListener('submit',e=>{
        e.preventDefault();
        const fields = Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,v.trim()]));
        if (!fields.title || !U.fromDateKey(fields.date) || fields.date>U.todayKey()) return showFormError(form,'请填写标题及不晚于今天的有效日期。');
        const item = {id:id||U.uid('event'),...fields};
        read().events = [...read().events.filter(x=>x.id!==item.id),item];
        if (filter !== 'all') filter = 'note';
        finishSave('病史已保存。',{preserveScroll:!!id});
      });
    }

    // Export only an opaque UID, a generic subject and local time, never the health record.
    function calendar(id) {
      const v = read().visits.find(row=>row.id===id);
      if (!v) return;
      const date = v.date.replaceAll('-','');
      const time = v.time ? 'T'+v.time.replace(':','')+'00' : '';
      const stamp = new Date().toISOString().replace(/[-:]/g,'').split('.')[0]+'Z';
      const uid = [...id].reduce((n,c)=>Math.imul(n ^ c.codePointAt(0),16777619)>>>0,2166136261);
      const content = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Dieji//Visit//ZH','CALSCALE:GREGORIAN','BEGIN:VEVENT',
        'UID:visit-'+uid+'@dieji.local','DTSTAMP:'+stamp,
        time?'DTSTART:'+date+time:'DTSTART;VALUE=DATE:'+date,
        time?'DURATION:PT30M':'DTEND;VALUE=DATE:'+U.dateKey(U.addDays(v.date,1)).replaceAll('-',''),
        'SUMMARY:复查提醒','CLASS:PRIVATE','TRANSP:TRANSPARENT','BEGIN:VALARM','TRIGGER:-P1D','ACTION:DISPLAY','DESCRIPTION:明日有复查计划','END:VALARM',
        'END:VEVENT','END:VCALENDAR',''].join('\r\n');
      downloadFile('复查提醒-'+date+'.ics',content,'text/calendar;charset=utf-8');
      showToast('请在系统日历中打开下载的文件，核对日期和提醒设置。','success',5500);
    }

    function summaryLines() {
      const s=read(), out=[];
      const meds = s.medications.filter(m=>m.startDate && m.startDate<=U.todayKey()).sort((a,b)=>b.startDate.localeCompare(a.startDate)).slice(0,4).reverse();
      if (meds.length) out.push('近期方案起始日　'+meds.map(m=>m.startDate+' '+plan(m)).join(' → '));
      const notes = [...s.events].sort(byDate);
      for (const type of ['不良反应','影像']) {
        const items = notes.filter(e=>e.type===type).slice(0,type==='影像'?1:3).reverse();
        if (items.length) out.push(type+'　'+items.map(e=>e.date+' '+e.title+(e.note?' · '+e.note:'')).join(' / '));
      }
      const recent = notes.find(e=>e.type==='就诊' && e.date <= U.todayKey());
      if (recent) out.push('最近就诊　'+recent.date+' '+recent.title+(recent.note?' · '+recent.note:''));
      const v=M.upcomingVisit(s);
      if (v) out.push('下次计划　'+[v.date,v.time,v.type,v.purpose].filter(Boolean).join(' · '));
      return out.length ? out : ['暂无相关记录'];
    }
    function summary() {
      return `<section class="report-section report-path"><div class="report-section-head"><span class="report-number">05</span><h2>病程与复查</h2><span>近期调整及重要病史节选</span></div>${summaryLines().map(t=>`<p>${esc(t)}</p>`).join('')}</section>`;
    }
    async function act(action,trigger) {
      const {id}=trigger.dataset;
      switch(action) {
        case 'journey-order': ascending=!ascending; refresh(); break;
        case 'journey-filter': filter=trigger.dataset.filter; refresh(); break;
        case 'journey-new': openEvent(); return;
        case 'journey-edit': openEvent(id); return;
        case 'journey-ics': calendar(id); return;
        case 'journey-delete':
          if (await confirmDialog({title:'删除这条病史？',message:'仅删除这一条病史，化验和用药记录会保留。',confirmLabel:'删除'})) {
            read().events = read().events.filter(e=>e.id!==id);
            finishSave('已删除病史。');
          }
          return;
        default: return;
      }
      document.querySelector(action==='journey-order'?'[data-action="journey-order"]':'.path-bar [aria-pressed="true"]')?.focus({preventScroll:true});
    }
    return {render,act,summary,summaryLines};
  };
})(window.JK);
