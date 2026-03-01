// CourseWeb Deadline Tracker - Content Script
// Only runs on courseweb.sliit.lk

const ALLOWED_HOST = "courseweb.sliit.lk";
function isAllowedHost() {
  return window.location.hostname.toLowerCase() === ALLOWED_HOST ||
         window.location.hostname.toLowerCase().endsWith(`.${ALLOWED_HOST}`);
}
if (!isAllowedHost()) throw new Error('Not on allowed host');

// ─── Constants ────────────────────────────────────────────────────────────────
const CENTERS    = ['Malabe', 'Kandy', 'Northern', 'Colombo'];
const BATCH_TYPES = ['Weekday', 'Weekend'];

// ─── Batch Helpers ────────────────────────────────────────────────────────────
function getUserBatch(cb) {
  chrome.storage.local.get(['userCenter', 'userBatchType'], r =>
    cb(r.userCenter || null, r.userBatchType || null)
  );
}

/**
 * Returns true if a task is relevant for this user.
 * - If task name contains a center keyword → must match userCenter
 * - If task name contains weekday/weekend  → must match userBatchType
 * - If task has NEITHER keyword            → always include (generic task)
 */
function isRelevantForUser(taskName, userCenter, userBatchType) {
  if (!userCenter && !userBatchType) return true;
  const n = taskName.toLowerCase();
  const hasCenterKw = CENTERS.some(c => n.includes(c.toLowerCase()));
  const hasBatchKw  = n.includes('weekday') || n.includes('weekend');
  if (!hasCenterKw && !hasBatchKw) return true;
  if (hasCenterKw && userCenter && !n.includes(userCenter.toLowerCase())) return false;
  if (hasBatchKw  && userBatchType && !n.includes(userBatchType.toLowerCase())) return false;
  return true;
}

// ─── Module Helpers ───────────────────────────────────────────────────────────
function detectCurrentModule() {
  const h = document.querySelector('.page-header-headings h1, .course-fullname, #page-header h1');
  if (h) return h.textContent.trim();
  const crumbs = document.querySelectorAll('.breadcrumb-item');
  if (crumbs.length >= 2) return crumbs[crumbs.length - 2].textContent.trim();
  return document.title.replace(' | CourseWeb', '').trim();
}
function getModuleCode(title) {
  const m = title.match(/([A-Z]{2}\d{4})/);
  return m ? m[1] : null;
}
function buildModuleLabel(raw) {
  return raw
    .replace(/^Course:\s*/i, '')
    .replace(/\s*\[.*?\]\s*\|\s*CourseWeb\s*$/i, '')
    .replace(/\s*\[.*?\]\s*$/i, '')
    .trim();
}
function buildShortModuleDisplay(code, full) {
  if (!full) return code || 'Unknown';
  let name = full
    .replace(/^Course:\s*/i, '')
    .replace(/\s*\[.*?\]\s*\|\s*CourseWeb\s*$/i, '')
    .replace(code ? new RegExp(`${code}\\s*[-–]?\\s*`, 'i') : '', '')
    .trim();
  if (code && name) return `${code} · ${name.substring(0, 20)}`;
  return (code || name || full).substring(0, 28);
}

// ─── Deadline Extraction ──────────────────────────────────────────────────────
function extractDeadlines(userCenter, userBatchType, silent) {
  const deadlines   = [];
  const moduleTitle = detectCurrentModule();
  const moduleLabel = buildModuleLabel(moduleTitle);
  const moduleCode  = getModuleCode(moduleTitle);
  const pageUrl     = window.location.href;

  function push(rawTask, date, type) {
    if (!rawTask || !date) return;
    const task = rawTask
      .replace(/\s*(Assignment|Quiz|Forum|File|URL|Page)\s*$/i, '')
      .replace(/\s+/g, ' ').trim();
    if (!task) return;
    if (!isRelevantForUser(task, userCenter, userBatchType)) return;
    deadlines.push({
      id: generateId(task + date + pageUrl),
      task, date,
      module:     moduleLabel,
      moduleCode: moduleCode,
      url:        pageUrl,
      pageUrl:    pageUrl,          // ← key: tracks which page this came from
      type,
      done:       false,
      extractedAt: new Date().toISOString()
    });
  }

  // ── Method 1: Moodle activity items with inline due dates ──
  document.querySelectorAll(
    '.activity-item, .activityinstance, .mod-indent, [data-region="activity-item"]'
  ).forEach(a => {
    const nameEl = a.querySelector('.instancename, .activityname, [data-region="activity-name"], .aalink');
    const dateEl = a.querySelector('.text-muted, .small, [class*="date"], [class*="due"], .activity-date');
    if (!nameEl || !dateEl) return;
    push(nameEl.textContent, parseDateFromText(dateEl.textContent), detectActivityType(a));
  });

  // ── Method 2: Due date table rows (individual assignment submission pages) ──
  document.querySelectorAll('tr, .summary').forEach(row => {
    const lbl = row.querySelector('td:first-child, .c0, dt');
    const val = row.querySelector('td:last-child, .c1, dd');
    if (!lbl || !val) return;
    const lt = lbl.textContent.toLowerCase().trim();
    if (!lt.includes('due date') && !lt.includes('deadline') && !lt.includes('cut-off')) return;
    const name = document.querySelector('.page-header-headings h1, h2')?.textContent.trim() || 'Assignment';
    push(name, parseDateFromText(val.textContent.trim()), 'assignment');
  });

  // ── Method 3: Calendar / timeline events ──
  document.querySelectorAll('[data-region="event-item"], .event, .calendar_event_course').forEach(item => {
    const titleEl = item.querySelector('.name, .event_description, h3, h4');
    const dateEl  = item.querySelector('.date, time, [data-region="event-time"]');
    if (!titleEl || !dateEl) return;
    push(titleEl.textContent.trim(), parseDateFromText(dateEl.textContent), 'event');
  });

  // ── Method 4: Course section announcement blocks ──────────────────────────────
  // Handles SE3030-style pages where assignments are in rich text announcement blocks.
  // Each .activity or .section can contain a label/announcement with a task name + date.
  //
  // Keywords that signal this block is an ASSIGNMENT (not a lecture/lab resource):
  const ASSIGN_KW = /\b(assignment|submission|submit|deadline|due date|evaluation|viva|debate)\b/i;
  // Keywords that signal this block is NOT an assignment (ignore it):
  const IGNORE_KW = /\b(lecture|make-up|make up|holiday|recording|reading|reference|book|url|meeting|teams|join|lab sheet|lab 0|lab \d|lab\s*\d)\b/i;
  // Date patterns: DD/MM/YYYY, DD-MM-YYYY, DD MonthName YYYY, YYYY-MM-DD
  const DATE_RE = /\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+\d{4})/gi;

  document.querySelectorAll('.activity, [data-region="activity-item"], li.activity').forEach(activityEl => {
    // Get the activity's display name (the link text / label heading)
    const nameEl = activityEl.querySelector(
      '.instancename, .activityname, [data-region="activity-name"], .aalink span:first-child, h3, h4'
    );
    // Get the announcement body text (the expanded description / label content)
    const bodyEl = activityEl.querySelector(
      '.no-overflow, .summary, .description, .contentwithoutlink, [data-region="activity-information"]'
    );

    const activityName = nameEl?.textContent.replace(/\s+/g,' ').trim() || '';
    const bodyText     = bodyEl?.textContent.replace(/\s+/g,' ').trim() || '';
    const fullText     = (activityName + ' ' + bodyText).replace(/\s+/g,' ');

    // Skip if this activity doesn't look like an assignment announcement
    if (!ASSIGN_KW.test(fullText)) return;
    if (IGNORE_KW.test(activityName)) return; // skip lecture/lab resource names

    // Find the best task name:
    // Priority 1 — explicit "Assignment XX" pattern in the name or body
    let taskName = null;
    const explicitMatch = fullText.match(
      /\b(Assignment\s+\d+[^\n\.]{0,80}|Lab\s+\d+\s+Submission[^\n\.]{0,60}|Evaluation[^\n\.]{0,60}|Viva[^\n\.]{0,60}|Debate[^\n\.]{0,60})/i
    );
    if (explicitMatch) {
      taskName = explicitMatch[1]
        .replace(/\s+/g,' ')
        .replace(/\[.*?\]/g,'')
        .trim()
        .substring(0, 80);
    }
    // Priority 2 — the activity name itself (if it mentions assignment)
    if (!taskName && ASSIGN_KW.test(activityName)) {
      taskName = activityName.substring(0, 80);
    }
    // Priority 3 — first sentence of body that mentions an assignment
    if (!taskName) {
      const firstSentence = bodyText.match(/[^.!?\n]{10,120}/)?.[0]?.trim();
      if (firstSentence && ASSIGN_KW.test(firstSentence)) taskName = firstSentence.substring(0, 80);
    }
    if (!taskName) return; // couldn't find a meaningful task name

    // Find ALL dates in the body text (ignore [Published] and [Updated] — those are publish dates not deadlines)
    // But if there's a deadline/due/submission date, prefer that
    let deadlineDate = null;

    // First pass: look for explicit deadline/submission/due markers
    for (const m of bodyText.matchAll(
      /(?:deadline|due|submission\s+deadline|submit\s+by|closes?)[\s:\-–]+(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+\w+\s+\d{4}|\d{4}-\d{2}-\d{2})/gi
    )) {
      deadlineDate = parseDateFromText(m[1]);
      if (deadlineDate) break;
    }

    // Second pass: if no explicit deadline found, collect all dates in the block
    if (!deadlineDate) {
      const allDates = [...bodyText.matchAll(DATE_RE)]
        .map(m => parseDateFromText(m[1]))
        .filter(Boolean);

      // Filter out "published/updated" dates (they appear right after those words)
      const publishDates = new Set(
        [...bodyText.matchAll(/(?:published|updated|released)[\s\-:–]+(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})/gi)]
          .map(m => parseDateFromText(m[1]))
          .filter(Boolean)
      );
      const submissionDates = allDates.filter(d => !publishDates.has(d));

      // If we have non-publish dates, take the latest one (likely the deadline)
      if (submissionDates.length > 0) {
        deadlineDate = submissionDates.sort().pop();
      } else if (allDates.length > 0) {
        // Fall back to any date — take the latest
        deadlineDate = allDates.sort().pop();
      }
    }

    if (deadlineDate) push(taskName, deadlineDate, 'assignment');
  });

  // ── Method 5: Scan section-level labels/announcements (General section) ──────
  // For the SE3030 "General" section where "Assignment 01" spec is posted as a label
  document.querySelectorAll('.label, .mod-indent .no-overflow, .section .no-overflow').forEach(labelEl => {
    const text = labelEl.textContent.replace(/\s+/g,' ').trim();
    if (!ASSIGN_KW.test(text) || IGNORE_KW.test(text.substring(0,60))) return;

    // Look for the assignment name
    const nameMatch = text.match(
      /\b(Assignment\s+\d+[^\n\.]{0,80}|Evaluation[^\n\.]{0,60}|Debate[^\n\.]{0,60})/i
    );
    if (!nameMatch) return;
    const taskName = nameMatch[1].replace(/\s+/g,' ').replace(/\[.*?\]/g,'').trim().substring(0,80);

    // Find deadline date — ignore publish/update dates
    let deadlineDate = null;
    for (const m of text.matchAll(
      /(?:deadline|due|submit\s+by|submission)[\s:\-–]+(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+\w+\s+\d{4})/gi
    )) {
      deadlineDate = parseDateFromText(m[1]);
      if (deadlineDate) break;
    }
    if (deadlineDate) push(taskName, deadlineDate, 'assignment');
  });

  // ── Method 6: [Published/Updated - DD/MM/YYYY] bracket pattern ───────────────
  // SE3030 uses "[Published - 23/02/2026]" inside assignment announcement blocks.
  document.querySelectorAll('.activity, li.activity').forEach(actEl => {
    const body = actEl.querySelector('.no-overflow, .summary, .description, .contentwithoutlink');
    if (!body) return;
    const bodyText = body.textContent.replace(/\s+/g,' ').trim();
    if (!/\[(published|updated)\s*[-–]\s*\d/i.test(bodyText)) return;
    if (!ASSIGN_KW.test(bodyText)) return;

    // Task name: heading in block or instancename
    const headingEl = actEl.querySelector('strong, b, h3, h4, .instancename, .activityname, [data-region="activity-name"]');
    let taskName = headingEl?.textContent.replace(/\s+/g,' ').trim() || '';
    if (taskName.length < 8) {
      const m = bodyText.match(/\b(Assignment\s+\d+[^\.]{0,80})/i);
      taskName = m ? m[1].trim() : taskName;
    }
    if (!taskName || taskName.length < 4) return;
    taskName = taskName.replace(/\[.*?\]/g,'').replace(/\s+/g,' ').trim().substring(0,90);
    if (IGNORE_KW.test(taskName)) return;

    // Prefer an explicit deadline date
    let date = null;
    for (const m of bodyText.matchAll(
      /(?:deadline|due|submit\s+by|submission\s+deadline)[\s:\-–]+(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{1,2}\s+\w+\s+\d{4})/gi
    )) {
      date = parseDateFromText(m[1]);
      if (date) break;
    }
    // Fall back to latest [Published/Updated] bracket date
    if (!date) {
      const bracketDates = [...bodyText.matchAll(/\[(?:published|updated)[\s\-–:]+(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})/gi)]
        .map(m => parseDateFromText(m[1]))
        .filter(Boolean)
        .sort();
      if (bracketDates.length > 0) date = bracketDates[bracketDates.length - 1];
    }
    if (date) push(taskName, date, 'assignment');
  });

  if (deadlines.length > 0) {
    saveDeadlines(deadlines, pageUrl);
    if (!silent) showExtractionNotice(deadlines.length);
  } else if (!silent) {
    showExtractionNotice(0);
  }
  return deadlines;
}

function detectActivityType(el) {
  const c = el.className || '';
  const i = el.querySelector('.activityiconcontainer img, .icon')?.src || '';
  if (c.includes('assign') || i.includes('assign')) return 'assignment';
  if (c.includes('quiz')   || i.includes('quiz'))   return 'quiz';
  if (c.includes('forum')  || i.includes('forum'))  return 'forum';
  if (c.includes('resource')|| i.includes('resource')) return 'resource';
  return 'task';
}

// ─── Date Parsing ─────────────────────────────────────────────────────────────
function parseDateFromText(text) {
  if (!text) return null;
  text = text.trim();
  const iso = text.match(/(\d{4}-\d{1,2}-\d{1,2})/);
  if (iso) { const d = new Date(iso[1]); if (!isNaN(d)) return iso[1]; }
  const lng = text.match(/(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/i);
  if (lng) { const d = new Date(`${lng[2]} ${lng[1]}, ${lng[3]}`); if (!isNaN(d)) return d.toISOString().split('T')[0]; }
  const us  = text.match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})/i);
  if (us)  { const d = new Date(`${us[1]} ${us[2]}, ${us[3]}`); if (!isNaN(d)) return d.toISOString().split('T')[0]; }
  const sl  = text.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (sl)  { let [_,a,b,c]=sl; if(c.length===2)c='20'+c; const d=new Date(`${c}-${b.padStart(2,'0')}-${a.padStart(2,'0')}`); if(!isNaN(d)) return d.toISOString().split('T')[0]; }
  const sh  = text.match(/(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+(\d{4})/i);
  if (sh)  { const d = new Date(`${sh[2]} ${sh[1]}, ${sh[3]}`); if (!isNaN(d)) return d.toISOString().split('T')[0]; }
  return null;
}

// ─── Storage ──────────────────────────────────────────────────────────────────
function generateId(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) { h = ((h << 5) - h) + str.charCodeAt(i); h |= 0; }
  return Math.abs(h).toString(36);
}

function saveDeadlines(newDeadlines, pageUrl) {
  chrome.storage.local.get(['deadlines'], r => {
    let all = r.deadlines || [];
    let added = 0;
    newDeadlines.forEach(dl => {
      const idx = all.findIndex(x => x.id === dl.id);
      if (idx === -1) { all.push(dl); added++; }
      else { all[idx].pageUrl = pageUrl; } // refresh pageUrl
    });
    chrome.storage.local.set({ deadlines: all }, () => {
      if (added > 0)
        chrome.runtime.sendMessage({ action: 'deadlinesExtracted', count: all.filter(d => !d.done).length });
    });
  });
}

// ─── Extraction Notice ────────────────────────────────────────────────────────
function showExtractionNotice(count) {
  document.querySelector('.cdt-notice')?.remove();
  const n = document.createElement('div');
  n.className = 'cdt-notice';
  if (count > 0) {
    n.innerHTML = `<span>📅</span><span>Found <strong>${count}</strong> deadline${count!==1?'s':''} on this page</span>`;
  } else {
    n.setAttribute('style','background:#1e3a5f !important;color:#93c5fd !important;border-color:rgba(147,197,253,0.2) !important;');
    n.innerHTML = `<span>🔍</span><span>No new deadlines found on this page</span>`;
  }
  document.body.appendChild(n);
  setTimeout(() => { n.classList.add('cdt-notice-hide'); setTimeout(() => n.remove(), 400); }, 3000);
}

// ─── Batch Selector Modal ─────────────────────────────────────────────────────
function showBatchSelectorModal(onConfirm) {
  document.querySelector('.cdt-batch-modal')?.remove();
  chrome.storage.local.get(['userCenter','userBatchType'], stored => {
    let sel  = stored.userCenter    || '';
    let selB = stored.userBatchType || '';
    const modal = document.createElement('div');
    modal.className = 'cdt-batch-modal';
    modal.innerHTML = `
      <div class="cdt-bm-backdrop"></div>
      <div class="cdt-bm-box">
        <div class="cdt-bm-header">
          <span class="cdt-bm-icon">🎓</span>
          <div>
            <div class="cdt-bm-title">Your Study Center & Batch</div>
            <div class="cdt-bm-sub">Only your group's deadlines will be saved</div>
          </div>
        </div>
        <div class="cdt-bm-section">
          <div class="cdt-bm-label">Study Center</div>
          <div class="cdt-bm-chips" id="cdtCenterChips">
            ${CENTERS.map(c=>`<button class="cdt-chip${sel===c?' active':''}" data-v="${c}">${c}</button>`).join('')}
          </div>
        </div>
        <div class="cdt-bm-section">
          <div class="cdt-bm-label">Batch Type</div>
          <div class="cdt-bm-chips" id="cdtBatchChips">
            ${BATCH_TYPES.map(b=>`<button class="cdt-chip${selB===b?' active':''}" data-v="${b}">${b}</button>`).join('')}
          </div>
        </div>
        <div class="cdt-bm-note">
          💡 Filters tasks like <strong>"Lab 03 - Malabe"</strong> to only show yours.<br>
          Generic tasks (no center keyword) are always included.
        </div>
        <div class="cdt-bm-footer">
          <button class="cdt-bm-skip">Skip (Show All)</button>
          <button class="cdt-bm-confirm">Scan Page →</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    modal.querySelectorAll('#cdtCenterChips .cdt-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        modal.querySelectorAll('#cdtCenterChips .cdt-chip').forEach(b=>b.classList.remove('active'));
        sel = sel === btn.dataset.v ? '' : btn.dataset.v;
        if (sel) btn.classList.add('active');
      });
    });
    modal.querySelectorAll('#cdtBatchChips .cdt-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        modal.querySelectorAll('#cdtBatchChips .cdt-chip').forEach(b=>b.classList.remove('active'));
        selB = selB === btn.dataset.v ? '' : btn.dataset.v;
        if (selB) btn.classList.add('active');
      });
    });
    modal.querySelector('.cdt-bm-backdrop').addEventListener('click', () => modal.remove());
    modal.querySelector('.cdt-bm-skip').addEventListener('click', () => { modal.remove(); onConfirm(null, null); });
    modal.querySelector('.cdt-bm-confirm').addEventListener('click', () => {
      chrome.storage.local.set({ userCenter: sel, userBatchType: selB });
      modal.remove();
      onConfirm(sel||null, selB||null);
    });
  });
}

// ─── Module Detection (for popup) ────────────────────────────────────────────
function detectAvailableModules() {
  const modules = [];
  document.querySelectorAll(
    '.list-group-item[data-key], .coursebox, [data-courseid], .course-info-container a, nav a[href*="/course/view.php"]'
  ).forEach(link => {
    const url = link.href || link.querySelector('a')?.href;
    if (!url?.includes('/course/view.php')) return;
    const title = link.textContent.trim().replace(/\s+/g,' ');
    const code  = title.match(/([A-Z]{2}\d{4})/)?.[1]||null;
    if (title.length > 3) modules.push({ code, title: title.substring(0,80), url });
  });
  document.querySelectorAll('.popover-region-notifications [href*="course"], .nav-link[href*="course"]').forEach(link => {
    const title = link.textContent.trim().replace(/\s+/g,' ');
    const code  = title.match(/([A-Z]{2}\d{4})/)?.[1]||null;
    if (title.length > 3 && link.href?.includes('/course/view.php'))
      modules.push({ code, title: title.substring(0,80), url: link.href });
  });
  const seen = new Set();
  return modules.filter(m => { if (seen.has(m.url)) return false; seen.add(m.url); return true; });
}

// ─── Floating Button ──────────────────────────────────────────────────────────
function addFloatingButton() {
  if (document.querySelector('.cdt-fab')) return;
  const btn = document.createElement('button');
  btn.className = 'cdt-fab';
  btn.title = 'View Deadlines';
  btn.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
      <line x1="16" y1="2" x2="16" y2="6"></line>
      <line x1="8" y1="2" x2="8" y2="6"></line>
      <line x1="3" y1="10" x2="21" y2="10"></line>
    </svg>
    <span>Deadlines</span>`;
  btn.addEventListener('click', showDeadlinePanel);
  document.body.appendChild(btn);
}

// ─── Deadline Panel ───────────────────────────────────────────────────────────
function showDeadlinePanel() {
  // Toggle: close if already open
  if (document.querySelector('.cdt-panel-overlay')) {
    document.querySelector('.cdt-panel-overlay').remove();
    return;
  }

  chrome.storage.local.get(['deadlines','userCenter','userBatchType'], result => {
    const allDeadlines  = result.deadlines    || [];
    const userCenter    = result.userCenter   || '';
    const userBatchType = result.userBatchType|| '';
    const pageUrl       = window.location.href;
    const batchLabel    = [userCenter, userBatchType].filter(Boolean).join(' · ') || 'All batches';

    const isModulePage = window.location.pathname.includes('/course/view.php') ||
                         window.location.pathname.includes('/mod/');

    // Count page-specific deadlines
    const pageCount = allDeadlines.filter(d => d.pageUrl === pageUrl || d.url === pageUrl).length;

    const overlay = document.createElement('div');
    overlay.className = 'cdt-panel-overlay';

    const panel = document.createElement('div');
    panel.className = 'cdt-panel';

    panel.innerHTML = `
      <div class="cdt-panel-header">
        <div class="cdt-panel-title">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
            <line x1="16" y1="2" x2="16" y2="6"></line>
            <line x1="8" y1="2" x2="8" y2="6"></line>
            <line x1="3" y1="10" x2="21" y2="10"></line>
          </svg>
          Deadline Tracker
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          <button class="cdt-batch-pill" id="cdtBatchPill" title="Change center/batch">🎓 ${escapeHtml(batchLabel)}</button>
          <button class="cdt-panel-close">✕</button>
        </div>
      </div>

      <div class="cdt-panel-toolbar">
        <button class="cdt-tb-btn cdt-scan-btn">
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          Scan Page
        </button>
        <div class="cdt-filter-tabs">
          ${isModulePage
            ? `<button class="cdt-filter active" data-filter="page">This Page${pageCount > 0 ? ` <span class="cdt-tab-count">${pageCount}</span>` : ''}</button>`
            : ''}
          <button class="cdt-filter${!isModulePage?' active':''}" data-filter="all">All</button>
          <button class="cdt-filter" data-filter="pending">Pending</button>
          <button class="cdt-filter" data-filter="done">Done</button>
        </div>
      </div>

      <div class="cdt-panel-body" id="cdtPanelBody"></div>

      <div class="cdt-panel-footer">
        <span class="cdt-footer-count">${allDeadlines.length} deadline${allDeadlines.length!==1?'s':''} tracked</span>
        <button class="cdt-clear-btn">Clear All</button>
      </div>`;

    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    currentFilter = isModulePage ? 'page' : 'all';
    renderDeadlines(allDeadlines, currentFilter, pageUrl);

    // ── Close ──
    panel.querySelector('.cdt-panel-close').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });

    // ── Batch pill ──
    panel.querySelector('#cdtBatchPill').addEventListener('click', () => {
      showBatchSelectorModal((c,b) => {
        panel.querySelector('#cdtBatchPill').textContent =
          `🎓 ${[c,b].filter(Boolean).join(' · ') || 'All batches'}`;
      });
    });

    // ── Scan button ──
    panel.querySelector('.cdt-scan-btn').addEventListener('click', () => {
      chrome.storage.local.get(['userCenter','userBatchType'], stored => {
        const hasPrefs = stored.userCenter || stored.userBatchType;

        const doScan = (center, batchType) => {
          const scanBtn = panel.querySelector('.cdt-scan-btn');
          scanBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg> Scanning...`;
          scanBtn.disabled = true;

          const ec = center    !== undefined ? center    : (stored.userCenter    || null);
          const eb = batchType !== undefined ? batchType : (stored.userBatchType || null);
          extractDeadlines(ec, eb, false);

          setTimeout(() => {
            scanBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg> Scan Page`;
            scanBtn.disabled = false;
            chrome.storage.local.get(['deadlines'], r => {
              // Switch to "This Page" after scanning on a module page
              if (isModulePage) {
                currentFilter = 'page';
                panel.querySelectorAll('.cdt-filter').forEach(b=>b.classList.remove('active'));
                panel.querySelector('[data-filter="page"]')?.classList.add('active');
              }
              renderDeadlines(r.deadlines||[], currentFilter, pageUrl);
              updateFooter(r.deadlines||[]);
            });
          }, 1200);
        };

        if (!hasPrefs) {
          // First time: show batch selector
          showBatchSelectorModal((c,b) => {
            panel.querySelector('#cdtBatchPill').textContent =
              `🎓 ${[c,b].filter(Boolean).join(' · ') || 'All batches'}`;
            doScan(c, b);
          });
        } else {
          doScan(undefined, undefined);
        }
      });
    });

    // ── Filter tabs ──
    panel.querySelectorAll('.cdt-filter').forEach(btn => {
      btn.addEventListener('click', () => {
        panel.querySelectorAll('.cdt-filter').forEach(b=>b.classList.remove('active'));
        btn.classList.add('active');
        currentFilter = btn.dataset.filter;
        chrome.storage.local.get(['deadlines'], r =>
          renderDeadlines(r.deadlines||[], currentFilter, pageUrl)
        );
      });
    });

    // ── Clear all ──
    panel.querySelector('.cdt-clear-btn').addEventListener('click', () => {
      if (confirm('Delete all tracked deadlines?')) {
        chrome.storage.local.set({ deadlines: [] }, () => {
          renderDeadlines([], currentFilter, pageUrl);
          updateFooter([]);
        });
      }
    });

    function updateFooter(dl) {
      const el = panel.querySelector('.cdt-footer-count');
      if (el) el.textContent = `${dl.length} deadline${dl.length!==1?'s':''} tracked`;
    }
  });
}

let currentFilter = 'all';

function renderDeadlines(deadlines, filter, pageUrl) {
  const body = document.getElementById('cdtPanelBody');
  if (!body) return;

  const today = new Date(); today.setHours(0,0,0,0);

  let filtered = deadlines;
  if (filter === 'page')    filtered = deadlines.filter(d => d.pageUrl === pageUrl || d.url === pageUrl);
  if (filter === 'pending') filtered = deadlines.filter(d => !d.done);
  if (filter === 'done')    filtered = deadlines.filter(d => d.done);

  if (filtered.length === 0) {
    const isPage = filter === 'page';
    body.innerHTML = `
      <div class="cdt-empty">
        <div class="cdt-empty-icon">${isPage ? '🔍' : filter === 'done' ? '🏁' : '📭'}</div>
        <p>${isPage
          ? 'No deadlines found for this page yet'
          : filter === 'done' ? 'No completed deadlines' : 'No deadlines tracked'}</p>
        <p class="cdt-empty-hint">${isPage
          ? 'Click "Scan Page" to detect deadlines on this module'
          : 'Visit a module page — deadlines are auto-detected'}</p>
      </div>`;
    return;
  }

  const sorted = [...filtered].sort((a,b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return new Date(a.date) - new Date(b.date);
  });

  body.innerHTML = '';
  sorted.forEach(dl => {
    const deadline = new Date(dl.date); deadline.setHours(0,0,0,0);
    const diff = Math.ceil((deadline - today) / 86400000);

    let urgency, daysLabel;
    if      (dl.done)    { urgency='done';    daysLabel='Submitted ✓'; }
    else if (diff < 0)   { urgency='past';    daysLabel=`${Math.abs(diff)}d overdue`; }
    else if (diff === 0) { urgency='urgent';  daysLabel='Due Today!'; }
    else if (diff === 1) { urgency='urgent';  daysLabel='Due Tomorrow'; }
    else if (diff <= 7)  { urgency='warning'; daysLabel=`${diff} days left`; }
    else                 { urgency='safe';    daysLabel=`${diff} days`; }

    const typeIcon = {assignment:'📝',quiz:'📋',forum:'💬',event:'🗓',resource:'📄',task:'✏️'}[dl.type]||'📌';
    const modDisplay = buildShortModuleDisplay(dl.moduleCode, dl.module);

    const item = document.createElement('div');
    item.className = `cdt-item cdt-item--${urgency}`;
    item.dataset.id = dl.id;
    item.innerHTML = `
      <label class="cdt-checkbox-wrap" title="${dl.done?'Mark pending':'Mark done'}">
        <input type="checkbox" class="cdt-checkbox" ${dl.done?'checked':''} />
        <span class="cdt-checkmark"></span>
      </label>
      <div class="cdt-item-main">
        <div class="cdt-item-task ${dl.done?'cdt-task-done':''}">${typeIcon} ${escapeHtml(dl.task)}</div>
        <div class="cdt-item-meta">
          <span class="cdt-item-module" title="${escapeHtml(dl.module)}">${escapeHtml(modDisplay)}</span>
          <span class="cdt-item-date">${formatDate(dl.date)}</span>
        </div>
      </div>
      <div class="cdt-item-right">
        <span class="cdt-badge cdt-badge--${urgency}">${daysLabel}</span>
        <button class="cdt-delete-btn" title="Delete">✕</button>
      </div>`;

    item.querySelector('.cdt-checkbox').addEventListener('change', e => {
      toggleDone(dl.id, e.target.checked);
      setTimeout(() => {
        chrome.storage.local.get(['deadlines'], r => renderDeadlines(r.deadlines||[], currentFilter, pageUrl));
      }, 300);
    });

    item.querySelector('.cdt-delete-btn').addEventListener('click', () => {
      chrome.storage.local.get(['deadlines'], r => {
        const updated = (r.deadlines||[]).filter(d => d.id !== dl.id);
        chrome.storage.local.set({ deadlines: updated }, () => {
          renderDeadlines(updated, currentFilter, pageUrl);
          const fc = document.querySelector('.cdt-footer-count');
          if (fc) fc.textContent = `${updated.length} deadline${updated.length!==1?'s':''} tracked`;
        });
      });
    });

    item.querySelector('.cdt-item-main').addEventListener('click', () => {
      if (dl.url) window.open(dl.url, '_blank');
    });

    body.appendChild(item);
  });
}

function toggleDone(id, isDone) {
  chrome.storage.local.get(['deadlines'], r => {
    const all = r.deadlines||[];
    const idx = all.findIndex(d => d.id === id);
    if (idx !== -1) {
      all[idx].done   = isDone;
      all[idx].doneAt = isDone ? new Date().toISOString() : null;
      chrome.storage.local.set({ deadlines: all });
    }
  });
}
function formatDate(s) {
  return new Date(s).toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
}
function escapeHtml(str) {
  const d = document.createElement('div'); d.textContent = str||''; return d.innerHTML;
}

// ─── Message Listener ─────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'triggerExtraction' || msg.action === 'showExtractionNotice') {
    getUserBatch((c,b) => extractDeadlines(c, b, true));
    sendResponse({ ok: true });
  }
  if (msg.action === 'getModules') sendResponse({ modules: detectAvailableModules() });
  return true;
});

// ─── Init ─────────────────────────────────────────────────────────────────────
window.__deadlineTrackerInit = function init() {
  addFloatingButton();
  const isCourseView = window.location.pathname.includes('/course/view.php') ||
                       window.location.pathname.includes('/mod/');
  if (isCourseView) {
    setTimeout(() => {
      if (document.querySelector('.course-content, .activity, .mod-indent, .activity-item')) {
        getUserBatch((c,b) => extractDeadlines(c, b, true)); // silent auto-scan
      }
    }, 2000);
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', window.__deadlineTrackerInit);
} else {
  window.__deadlineTrackerInit();
}

// SPA navigation watcher
let _lastUrl = location.href;
new MutationObserver(() => {
  if (location.href !== _lastUrl) {
    _lastUrl = location.href;
    setTimeout(window.__deadlineTrackerInit, 1200);
  }
}).observe(document, { subtree: true, childList: true });