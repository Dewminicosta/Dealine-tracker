// CourseWeb Deadline Tracker - Popup Script

let activeFilter = 'all';
let inSettings = false;
let pendingModuleSelection = [];

// ─── Init ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  bindUI();
  loadDeadlines();
  loadStats();
  chrome.storage.onChanged.addListener((changes, ns) => {
    if (ns === 'local' && changes.deadlines) { loadDeadlines(); loadStats(); }
  });
});

// ─── UI Bindings ──────────────────────────────────────────────────────────────
function bindUI() {
  document.querySelectorAll('.ftab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.ftab').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      activeFilter = btn.dataset.f;
      loadDeadlines();
    });
  });
  document.getElementById('settingsToggle').addEventListener('click', toggleSettings);
  document.getElementById('saveModulesBtn').addEventListener('click', saveModuleSelection);
  document.getElementById('openAddModal').addEventListener('click', () => {
    document.getElementById('addModal').classList.remove('hidden');
    document.getElementById('taskInput').focus();
  });
  document.getElementById('closeModal').addEventListener('click', closeAddModal);
  document.getElementById('cancelBtn').addEventListener('click', closeAddModal);
  document.getElementById('saveBtn').addEventListener('click', saveManualDeadline);
  document.getElementById('checkNowBtn').addEventListener('click', checkNow);
  document.getElementById('clearAllBtn').addEventListener('click', clearAll);
}

// ─── Settings / Module Selection ──────────────────────────────────────────────
function toggleSettings() {
  inSettings = !inSettings;
  const btn      = document.getElementById('settingsToggle');
  const main     = document.getElementById('mainView');
  const settings = document.getElementById('settingsView');
  btn.classList.toggle('active', inSettings);
  if (inSettings) { main.classList.add('hidden'); settings.classList.remove('hidden'); loadModules(); }
  else            { main.classList.remove('hidden'); settings.classList.add('hidden'); }
}

function loadModules() {
  const list = document.getElementById('moduleList');
  chrome.storage.local.get(['selectedModules','detectedModules'], result => {
    const selected = result.selectedModules || [];
    const detected = result.detectedModules || [];
    chrome.tabs.query({ active:true, currentWindow:true }, tabs => {
      const tab = tabs[0];
      if (tab?.url?.includes('courseweb.sliit.lk')) {
        chrome.tabs.sendMessage(tab.id, { action:'getModules' }, resp => {
          if (chrome.runtime.lastError || !resp?.modules?.length) {
            renderModules(list, detected, selected); return;
          }
          const merged = mergeModules(detected, resp.modules);
          chrome.storage.local.set({ detectedModules: merged });
          renderModules(list, merged, selected);
        });
      } else {
        renderModules(list, detected, selected);
      }
    });
  });
}

function mergeModules(existing, fresh) {
  const map = new Map();
  existing.forEach(m => map.set(m.url, m));
  fresh.forEach(m => map.set(m.url, m));
  return [...map.values()];
}

function renderModules(list, modules, selected) {
  if (!modules || modules.length === 0) {
    list.innerHTML = `
      <div class="module-loading">
        <div style="font-size:28px;margin-bottom:6px;">🔍</div>
        <div><strong>No modules detected yet.</strong><br>Navigate to a CourseWeb course page, then reopen this panel.</div>
      </div>`;
    pendingModuleSelection = [...selected];
    return;
  }
  pendingModuleSelection = [...selected];
  list.innerHTML = '';
  modules.forEach(mod => {
    const isSelected = selected.some(s => s.url === mod.url || (mod.code && s.code === mod.code));
    const item = document.createElement('div');
    item.className = `module-item${isSelected?' selected':''}`;
    item.dataset.url = mod.url;

    // Clean title: strip "Course: " and " | CourseWeb" suffix
    const shortTitle = mod.title
      .replace(/^Course:\s*/i, '')
      .replace(/\s*\[.*?\]\s*\|\s*CourseWeb\s*$/i, '')
      .replace(/\s*\[.*?\]\s*$/i, '')
      .trim();
    const codeTag = mod.code ? `<span class="module-item-code">${mod.code}</span>` : '';

    item.innerHTML = `
      <div class="module-item-check">${isSelected?'✓':''}</div>
      <div class="module-item-info">
        ${codeTag}
        <div class="module-item-title" title="${escapeHtml(mod.title)}">${escapeHtml(shortTitle)}</div>
      </div>`;

    item.addEventListener('click', () => {
      item.classList.toggle('selected');
      item.querySelector('.module-item-check').textContent = item.classList.contains('selected') ? '✓' : '';
      if (item.classList.contains('selected')) {
        if (!pendingModuleSelection.some(s => s.url === mod.url)) pendingModuleSelection.push(mod);
      } else {
        pendingModuleSelection = pendingModuleSelection.filter(s => s.url !== mod.url);
      }
    });
    list.appendChild(item);
  });
}

function saveModuleSelection() {
  chrome.storage.local.set({ selectedModules: pendingModuleSelection }, () => {
    const btn = document.getElementById('saveModulesBtn');
    btn.textContent = '✓ Saved!';
    setTimeout(() => { btn.textContent = 'Save Selection'; toggleSettings(); }, 1200);
  });
}

// ─── Deadline Loading & Rendering ─────────────────────────────────────────────
function loadDeadlines() {
  chrome.storage.local.get(['deadlines'], result =>
    renderDeadlines(result.deadlines||[], activeFilter)
  );
}

function renderDeadlines(deadlines, filter) {
  const list = document.getElementById('deadlineList');
  let items = deadlines;
  if (filter === 'pending') items = deadlines.filter(d => !d.done);
  if (filter === 'done')    items = deadlines.filter(d =>  d.done);

  if (items.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${filter==='done'?'🏁':'📭'}</div>
        <p>${filter==='done'?'No completed deadlines yet':'No deadlines tracked'}</p>
        <p class="empty-hint">${filter==='pending'||filter==='all'
          ?'Visit a module page — deadlines are auto-detected!'
          :'Tick checkboxes to mark assignments as done'}</p>
      </div>`;
    return;
  }

  const today = new Date(); today.setHours(0,0,0,0);
  const sorted = [...items].sort((a,b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return new Date(a.date) - new Date(b.date);
  });

  list.innerHTML = '';
  sorted.forEach(dl => { list.appendChild(createDlItem(dl, today)); });
}

function createDlItem(dl, today) {
  const deadline = new Date(dl.date); deadline.setHours(0,0,0,0);
  const diff = Math.ceil((deadline - today) / 86400000);

  let urgency, badge;
  if      (dl.done)    { urgency='done';    badge='✓ Submitted'; }
  else if (diff < 0)   { urgency='past';    badge=`${Math.abs(diff)}d overdue`; }
  else if (diff === 0) { urgency='urgent';  badge='Due Today!'; }
  else if (diff === 1) { urgency='urgent';  badge='Tomorrow'; }
  else if (diff <= 7)  { urgency='warning'; badge=`${diff} days left`; }
  else                 { urgency='safe';    badge=`in ${diff} days`; }

  const typeEmoji = {assignment:'📝',quiz:'📋',forum:'💬',event:'🗓',resource:'📄',task:'✏️'}[dl.type]||'📌';

  // Build a clean short module label: "SE3040 · App Frameworks"
  const code = dl.moduleCode || '';
  let modName = (dl.module||'')
    .replace(/^Course:\s*/i,'')
    .replace(/\s*\[.*?\]\s*\|\s*CourseWeb\s*$/i,'')
    .replace(/\s*\[.*?\]\s*$/i,'')
    .replace(code ? new RegExp(`${code}\\s*[-–]?\\s*`,'i') : '', '')
    .trim();
  const shortModule = code && modName
    ? `${code} · ${modName.substring(0,18)}`
    : (code || modName || 'Unknown').substring(0,24);

  const item = document.createElement('div');
  item.className = `dl-item dl-item--${urgency}`;
  item.innerHTML = `
    <label class="cb-wrap" title="${dl.done?'Mark as pending':'Mark as done'}">
      <input type="checkbox" class="cb-input" ${dl.done?'checked':''} />
      <div class="cb-box">${dl.done?'✓':''}</div>
    </label>
    <div class="dl-content">
      <div class="dl-task${dl.done?' done-text':''}">${typeEmoji} ${escapeHtml(dl.task)}</div>
      <div class="dl-meta">
        <span class="dl-module" title="${escapeHtml(dl.module||'')}">${escapeHtml(shortModule)}</span>
        <span class="dl-date">${formatDate(dl.date)}</span>
      </div>
    </div>
    <div class="dl-right">
      <span class="dl-badge dl-badge--${urgency}">${badge}</span>
      <button class="dl-del" title="Delete">✕</button>
    </div>`;

  item.querySelector('.cb-input').addEventListener('change', e => toggleDone(dl.id, e.target.checked));
  item.querySelector('.dl-content').addEventListener('click', () => { if (dl.url) chrome.tabs.create({ url: dl.url }); });
  item.querySelector('.dl-del').addEventListener('click', () => {
    chrome.storage.local.get(['deadlines'], r => {
      const updated = (r.deadlines||[]).filter(d => d.id !== dl.id);
      chrome.storage.local.set({ deadlines: updated }, () => { loadDeadlines(); loadStats(); });
    });
  });
  return item;
}

// ─── Stats ────────────────────────────────────────────────────────────────────
function loadStats() {
  chrome.storage.local.get(['deadlines'], result => {
    const deadlines = result.deadlines||[];
    const today = new Date(); today.setHours(0,0,0,0);
    let urgent=0, week=0, done=0;
    deadlines.forEach(dl => {
      if (dl.done) { done++; return; }
      const d = new Date(dl.date); d.setHours(0,0,0,0);
      const diff = Math.ceil((d-today)/86400000);
      if (diff>=0 && diff<=2) urgent++;
      if (diff>=0 && diff<=7) week++;
    });
    document.getElementById('urgentCount').textContent = urgent;
    document.getElementById('weekCount').textContent   = week;
    document.getElementById('doneCount').textContent   = done;
    document.getElementById('totalCount').textContent  = deadlines.length;
    const pending = deadlines.filter(d=>!d.done);
    if (pending.length > 0) {
      chrome.action.setBadgeText({ text: String(pending.length) });
      chrome.action.setBadgeBackgroundColor({ color: urgent>0?'#ef4444':'#f59e0b' });
    } else {
      chrome.action.setBadgeText({ text:'' });
    }
  });
}

// ─── Actions ──────────────────────────────────────────────────────────────────
function toggleDone(id, isDone) {
  chrome.storage.local.get(['deadlines'], result => {
    const all = result.deadlines||[];
    const idx = all.findIndex(d=>d.id===id);
    if (idx !== -1) {
      all[idx].done   = isDone;
      all[idx].doneAt = isDone ? new Date().toISOString() : null;
      chrome.storage.local.set({ deadlines:all }, () => { loadDeadlines(); loadStats(); });
    }
  });
}

function checkNow() {
  const btn = document.getElementById('checkNowBtn');
  btn.textContent = 'Checking...';
  chrome.runtime.sendMessage({ action:'checkDeadlines' }, () => {
    btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg> Done!`;
    loadStats();
    setTimeout(() => {
      btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg> Check Now`;
    }, 2000);
  });
}

function clearAll() {
  if (confirm('Delete all tracked deadlines?')) {
    chrome.storage.local.set({ deadlines:[] }, () => { loadDeadlines(); loadStats(); });
  }
}

// ─── Add Manual Deadline ──────────────────────────────────────────────────────
function closeAddModal() {
  document.getElementById('addModal').classList.add('hidden');
  ['taskInput','moduleInput','dateInput','urlInput'].forEach(id => {
    document.getElementById(id).value = '';
  });
}

function saveManualDeadline() {
  const task   = document.getElementById('taskInput').value.trim();
  const module = document.getElementById('moduleInput').value.trim();
  const date   = document.getElementById('dateInput').value;
  const url    = document.getElementById('urlInput').value.trim();
  if (!task || !module || !date) { alert('Please fill in Task, Module, and Date.'); return; }

  const id = Math.abs(hashStr(task+date+module)).toString(36);
  const newDl = {
    id, task, module,
    moduleCode: module.match(/([A-Z]{2}\d{4})/)?.[1] || null,
    date,
    url:  url || 'https://courseweb.sliit.lk',
    pageUrl: url || 'https://courseweb.sliit.lk',
    type: 'assignment',
    done: false,
    manual: true,
    extractedAt: new Date().toISOString()
  };

  chrome.storage.local.get(['deadlines'], result => {
    const all = result.deadlines||[];
    if (!all.some(d=>d.id===id)) all.push(newDl);
    chrome.storage.local.set({ deadlines:all }, () => { closeAddModal(); loadDeadlines(); loadStats(); });
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function formatDate(s) {
  return new Date(s).toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
}
function escapeHtml(str) {
  const d = document.createElement('div'); d.textContent = str||''; return d.innerHTML;
}
function hashStr(str) {
  let h = 0;
  for (let i=0; i<str.length; i++) h = Math.imul(31,h) + str.charCodeAt(i) | 0;
  return h;
}