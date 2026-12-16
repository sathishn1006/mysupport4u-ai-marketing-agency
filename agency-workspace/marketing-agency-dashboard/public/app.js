let state = null;

const byId = id => document.getElementById(id);

const esc = value =>
  String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

// Improved Markdown display for AI answers
function friendlyMarkdown(value) {
  const lines = String(value ?? '')
    .replace(/\r/g, '')
    .split('\n');

  let html = '';
  let inList = false;
  let listType = '';
  let tableRows = [];

  const inline = text => esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    );

  const closeList = () => {
    if (inList) {
      html += listType === 'ol' ? '</ol>' : '</ul>';
      inList = false;
      listType = '';
    }
  };

  const closeTable = () => {
    if (!tableRows.length) return;

    const rows = tableRows.filter(row =>
      !/^\s*\|?[\s:-]+\|[\s|:-]*$/.test(row)
    );

    if (rows.length) {
      html += '<div class="friendly-table-wrap"><table class="friendly-table">';

      rows.forEach((row, index) => {
        const cells = row
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(cell => cell.trim());

        const tag = index === 0 ? 'th' : 'td';

        html += '<tr>' +
          cells.map(cell => `<${tag}>${inline(cell)}</${tag}>`).join('') +
          '</tr>';
      });

      html += '</table></div>';
    }

    tableRows = [];
  };

  for (const raw of lines) {
    const line = raw.trim();

    if (!line) {
      closeList();
      closeTable();
      continue;
    }

    if (line.startsWith('|') && line.includes('|', 1)) {
      closeList();
      tableRows.push(line);
      continue;
    }

    closeTable();

    if (/^[-*_]{3,}$/.test(line)) {
      closeList();
      html += '<hr>';
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);

    if (heading) {
      closeList();
      const level = heading[1].length;
      html += `<h${level}>${inline(heading[2])}</h${level}>`;
      continue;
    }

    if (/^[-*+]\s+/.test(line)) {
      if (!inList || listType !== 'ul') {
        closeList();
        html += '<ul>';
        inList = true;
        listType = 'ul';
      }

      html += `<li>${inline(line.replace(/^[-*+]\s+/, ''))}</li>`;
      continue;
    }

    if (/^\d+[.)]\s+/.test(line)) {
      if (!inList || listType !== 'ol') {
        closeList();
        html += '<ol>';
        inList = true;
        listType = 'ol';
      }

      html += `<li>${inline(line.replace(/^\d+[.)]\s+/, ''))}</li>`;
      continue;
    }

    closeList();
    html += `<p>${inline(line)}</p>`;
  }

  closeList();
  closeTable();

  return html || '<p>No written result is available yet.</p>';
}

const friendlyStatus = status => ({
  Completed: 'Finished',
  Running: 'Working on it',
  Pending: 'Waiting to start',
  Failed: 'Needs attention',
  'Sheet Sync Failed': 'Finished, but report sync needs attention'
})[status] || status || 'Status not available';

const initials = name =>
  name.split(/\s+/).map(s => s[0]).slice(0, 2).join('').toUpperCase();

const statusClass = value =>
  String(value || '').toLowerCase()
    .replace(/[^a-z]+/g, '-')
    .replace(/(^-|-$)/g, '');

const statusPill = value =>
  `<span class="status ${statusClass(value)}">${esc(value)}</span>`;

const fmtDate = value => {
  if (!value) return 'No timestamp';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
};

const showBanner = (message, kind = 'info') => {
  const b = byId('banner');
  b.textContent = message;
  b.className = `banner ${kind}`;
  setTimeout(() => b.classList.add('hidden'), 8000);
};

async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

function pageHead(kicker, title, description, button = '') {
  return `<div class="page-head"><div>
    <div class="eyebrow">${kicker}</div>
    <h1>${title}</h1>
    <p>${description}</p>
  </div>${button}</div>`;
}

function metric(label, value, note, icon) {
  return `<div class="metric">
    <div class="metric-top"><span>${label}</span><span class="metric-icon">${icon}</span></div>
    <div class="metric-value">${value}</div>
    <div class="metric-note">${note}</div>
  </div>`;
}

function taskStatusCounts() {
  const cards = state.tasks;
  return {
    completed: cards.filter(t => t.status === 'Completed').length,
    running: cards.filter(t => t.status === 'Running').length,
    pending: cards.filter(t => t.status === 'Pending').length,
    failed: cards.filter(t => t.status === 'Failed').length
  };
}

function renderDashboard() {
  const recent = state.activity.slice(0, 4);
  const completed = state.tasks.filter(t => t.status === 'Completed').length;
  const running = state.tasks.filter(t => t.status === 'Running').length;

  byId('view-dashboard').innerHTML = `
  <div class="simple-welcome"><div>
    <div class="eyebrow">MYSUPPORT4U AI MARKETING AGENCY</div>
    <h1>Welcome! What would you like to do?</h1>
    <p>Your AI team is ready to help with marketing work.</p>
  </div></div>

  <div class="simple-actions">
    <button class="simple-action primary-action" data-go="assign">
      <span class="simple-icon">＋</span>
      <strong>Start a task</strong>
      <small>Give work to your AI team</small>
    </button>
    <button class="simple-action" data-go="employees">
      <span class="simple-icon">♧</span>
      <strong>My AI team</strong>
      <small>Meet your eight employees</small>
    </button>
    <button class="simple-action" data-go="monitor">
      <span class="simple-icon">▤</span>
      <strong>My results</strong>
      <small>See completed and ongoing work</small>
    </button>
    <button class="simple-action" data-summary>
      <span class="simple-icon">✉</span>
      <strong>Daily report</strong>
      <small>Preview your latest agency summary</small>
    </button>
  </div>

  <div class="simple-status">
    <div class="simple-status-heading">
      <h2>Today's activity</h2>
      <span>Updates automatically</span>
    </div>
    <div class="simple-stats">
      <div><strong>${state.agency.totalEmployees}</strong><span>AI employees</span></div>
      <div><strong>${completed}</strong><span>Tasks completed</span></div>
      <div><strong>${running}</strong><span>Tasks in progress</span></div>
    </div>
  </div>

  <div class="card simple-recent">
    <div class="card-heading">
      <div><h2>Recent work</h2><p>What your AI team has been doing</p></div>
      <button class="text-button" data-go="monitor">See all results →</button>
    </div>
    ${recent.length ? recent.map(a => `
      <div class="activity-row">
        <span class="activity-time">${esc(fmtDate(a.timestamp))}</span>
        <span class="activity-main">
          <strong>${esc(a.employee)}</strong> · ${esc(a.task)}
          <small>${esc(a.detail)}</small>
        </span>
        ${statusPill(a.status)}
      </div>
    `).join('') : '<div class="empty">No tasks yet. Select “Start a task” to begin.</div>'}
  </div>
  <div class="simple-settings-link">
    <button class="text-button" data-go="integrations">Advanced settings and connections</button>
  </div>`;
}

function renderEmployees(filter = '') {
  const list = state.employees.filter(e =>
    (e.name + ' ' + e.role).toLowerCase().includes(filter.toLowerCase())
  );

  byId('view-employees').innerHTML = `
    ${pageHead('TEAM', 'AI Employees', 'All eight roles and routine instructions are available for dashboard task routing. Personal workspaces and scheduled runs require a separate installation on your own machine.')}
    <div class="toolbar">
      <span class="muted">${list.length} of ${state.employees.length} employees</span>
      <input id="employee-search" class="search" placeholder="Search employees..." value="${esc(filter)}">
    </div>
    <div class="grid employee-grid">
      ${list.map(e => `
        <article class="card employee-card" data-employee="${esc(e.slug)}">
          <div class="employee-top">
            <span class="emp-avatar">${initials(e.name)}</span>
            <span><h3>${esc(e.name)}</h3><p>${esc(e.role)}</p></span>
          </div>
          <p>${esc(e.responsibilities || 'Configured employee role with scheduled routines.')}</p>
          <div class="employee-card-bottom">
            <span>${e.routines.length} configured routines</span>
            <div class="employee-statuses">
              ${statusPill(e.dashboardStatus || e.status)}
              ${statusPill(`Workspace ${e.workspaceStatus || 'Not installed'}`)}
            </div>
          </div>
        </article>
      `).join('')}
    </div>`;

  byId('employee-search').addEventListener('input', e =>
    renderEmployees(e.target.value)
  );
}

function renderAssign() {
  byId('view-assign').innerHTML = `
    ${pageHead(
      'WORKFLOW',
      'Give your AI team a task',
      'Describe what you need in plain English. Your AI Project Manager will choose the best employee and routine.'
    )}
    <div class="card form-card">
      <div class="callout">
        <strong>Automatic task assignment.</strong>
        You do not need to choose an employee or routine.
        The AI Project Manager reviews your request and assigns it to the most suitable configured AI employee.
      </div>
      <form id="task-form">
        <div class="form-grid">
          <div class="field full">
            <label for="description">What would you like the AI team to do?</label>
            <textarea id="description" minlength="8" maxlength="10000" required
              placeholder="For example: Give me five marketing ideas to promote my business."></textarea>
            <span class="helper">Describe the task and the result you expect. You can use ordinary English.</span>
          </div>
        </div>
        <div class="form-actions">
          <button type="reset" class="secondary">Clear</button>
          <button type="submit" id="assign-button" class="primary">Ask AI Project Manager</button>
        </div>
      </form>
      <div class="form-note">
        After submission, check Task Monitor to see which employee and routine were assigned and follow the result.
      </div>
    </div>`;

  byId('task-form').addEventListener('submit', submitTask);
}

async function submitTask(event) {
  event.preventDefault();

  const button = byId('assign-button');
  button.disabled = true;
  button.textContent = 'Submitting...';

  try {
    const response = await api('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: byId('description').value
      })
    });

    const task = response.task || response;

    showBanner(
      `Assigned to ${response.assignment?.employee || task.employeeName || 'an AI employee'}${response.assignment?.routine ? ` · ${response.assignment.routine}` : ''}. Watch the task in Task Monitor.`,
      'info'
    );

    location.hash = '#monitor';
    await refreshState();
  } catch (error) {
    showBanner(error.message, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Ask AI Project Manager';
  }
}

function renderMonitor(statusFilter = '', employeeFilter = '') {
  const tasks = state.tasks;
  const employees = [...new Set(
    tasks.map(t => t.employee || t.employeeName).filter(Boolean)
  )];

  const filtered = tasks.filter(t =>
    (!statusFilter || t.status === statusFilter) &&
    (!employeeFilter || (t.employee || t.employeeName) === employeeFilter)
  );

  byId('view-monitor').innerHTML = `
    ${pageHead('YOUR WORK', 'My results', 'All saved tasks from your AI team, including records recovered from Google Sheets.')}
    <div class="toolbar">
      <span class="muted">Showing ${filtered.length} of ${tasks.length} saved tasks</span>
      <div>
        <select id="task-status-filter" class="search">
          <option value="">All statuses</option>
          ${['Pending', 'Running', 'Completed', 'Failed', 'Sheet Sync Failed'].map(s =>
            `<option value="${s}">${s}</option>`
          ).join('')}
        </select>
        <select id="task-employee-filter" class="search">
          <option value="">All employees</option>
          ${employees.map(e => `<option value="${esc(e)}">${esc(e)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="card">
      <div class="card-heading">
        <div><h2>Task records</h2><p>Your task history is combined from the dashboard and your Google Sheets ledger.</p></div>
        <button class="secondary" data-refresh>Refresh records</button>
      </div>
      ${filtered.length ? `
        <table class="table">
          <thead><tr>
            <th>Task</th><th>Employee</th><th>Routine</th>
            <th>Status</th><th>Updated</th><th>Details</th>
          </tr></thead>
          <tbody>
            ${filtered.map(t => `
              <tr>
                <td class="task-title">${esc(t.title || t.description)}</td>
                <td>${esc(t.employee || t.employeeName)}</td>
                <td>${esc(t.routineId || 'Board')}</td>
                <td>${statusPill(t.status)}</td>
                <td>${esc(fmtDate(t.updatedAt || t.timestamp))}</td>
                <td><button class="text-button" data-task="${esc(t.id || '')}">Open details</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      ` : '<div class="empty">No records match these filters.</div>'}
    </div>`;

  const statusSelect = byId('task-status-filter');
  const employeeSelect = byId('task-employee-filter');

  statusSelect.value = statusFilter;
  employeeSelect.value = employeeFilter;

  statusSelect.addEventListener('change', () =>
    renderMonitor(statusSelect.value, employeeSelect.value)
  );

  employeeSelect.addEventListener('change', () =>
    renderMonitor(statusSelect.value, employeeSelect.value)
  );
}

function renderReports() {
  byId('view-reports').innerHTML = `
    ${pageHead('LIBRARY', 'Reports and outputs', 'Existing employee deliverables discovered in the project workspace.')}
    <div class="report-list">
      ${state.reports.map(r => `
        <article class="card report-card">
          <span class="report-icon">▤</span>
          <div>
            <h3>${esc(r.title)}</h3>
            <p>${esc(r.type)} · ${esc(r.employee)}</p>
            <button class="text-button" data-report="${esc(r.path.split('/').pop())}">Open report →</button>
          </div>
        </article>
      `).join('')}
    </div>
    ${state.reports.filter(r => r.format === 'pdf').map(r => `
      <article class="card report-pdf-actions">
        <div>
          <strong>${esc(r.title)}</strong>
          <p>Download a copy or open it in your browser's PDF viewer to print.</p>
        </div>
        <div class="report-actions">
          <a class="secondary" href="/api/reports/${encodeURIComponent(r.id)}/pdf?download=1">Download PDF</a>
          <button class="primary" data-print-report="${esc(r.id)}">Print</button>
        </div>
      </article>
    `).join('')}
    ${state.reports.length ? '' : '<div class="card empty">No report artifacts were found.</div>'}`;
}

function renderSpecialistFleet() {
  const specialists = state.employees.filter(e => e.slug !== 'chief-of-staff');

  return `
    <div class="card" style="margin-bottom:15px">
      <div class="card-heading">
        <div>
          <h2>Seven specialist employees</h2>
          <p>Workspace state and run history from each employee's own files</p>
        </div>
      </div>
      ${specialists.map(e => {
        const last = e.lastRun;
        const label = e.failedRuns ? 'Failed history'
          : e.incompleteBoardTasks ? 'Pending work'
          : e.runCount ? 'Recorded' : 'No runs recorded';

        return `
          <div class="activity-row">
            <span class="activity-time">${e.runCount} runs</span>
            <span class="activity-main">
              <strong>${esc(e.name)}</strong>
              <small>${esc(e.status)} · Last run ${esc(fmtDate(last && (last.end || last.start)))} · ${e.failedRuns} failed records · ${e.incompleteBoardTasks} incomplete board items</small>
            </span>
            ${statusPill(label)}
          </div>`;
      }).join('')}
    </div>`;
}

function renderManager() {
  const rows = state.tasks;

  byId('view-manager').innerHTML = `
    ${pageHead('OVERSIGHT', 'Project manager', 'Task tracking assembled from actual employee boards, run logs and dashboard submissions.')}
    <div class="callout">
      <strong>Source coverage:</strong> this view uses existing project records. It does not create placeholder tasks for employees with no run records.
      Google Sheets status: ${esc(state.integrations.googleSheets.status)}.
    </div>
    ${renderSpecialistFleet()}
    <div class="card">
      <div class="card-heading">
        <div><h2>Agency task register</h2><p>Timestamp, employee, task performed and recorded output status</p></div>
        <span class="tag">${rows.length} records</span>
      </div>
      ${rows.length ? `
        <table class="table">
          <thead><tr>
            <th>Timestamp</th><th>Agent name</th>
            <th>Task performed</th><th>Output status</th>
          </tr></thead>
          <tbody>
            ${rows.map(r => `
              <tr>
                <td>${esc(fmtDate(r.updatedAt || r.timestamp))}</td>
                <td>${esc(r.employee || r.employeeName)}</td>
                <td class="task-title">${esc(r.title || r.description)}</td>
                <td>${statusPill(r.status)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      ` : '<div class="empty">No task records found in employee workspaces.</div>'}
    </div>
    <div class="grid columns" style="margin-top:15px">
      <div class="card">
        <div class="card-heading">
          <div><h2>Google Sheets</h2><p>Optional integration status</p></div>
          ${statusPill(state.integrations.googleSheets.status)}
        </div>
        <p class="muted">${esc(state.integrations.googleSheets.detail)}</p>
      </div>
      <div class="card">
        <div class="card-heading">
          <div><h2>Daily summary</h2><p>Preview a summary from recorded task data</p></div>
          ${statusPill(state.integrations.dailyEmail.status)}
        </div>
        <button class="secondary" data-summary>Preview daily summary</button>
      </div>
    </div>`;
}

function renderIntegrations() {
  byId('view-integrations').innerHTML = `
    ${pageHead('CONNECTIONS', 'Integrations', 'Verified configuration status. Credentials are never returned to the browser.')}
    <div class="grid integration-grid">
      ${Object.entries(state.integrations).map(([key, item]) => `
        <div class="card integration-card">
          <h3>${key === 'googleSheets' ? 'Google Sheets'
            : key === 'dailyEmail' ? 'Daily email reporting'
            : 'Codex employee execution'}</h3>
          ${statusPill(item.status)}
          <p>${esc(item.detail)}</p>
          ${key === 'dailyEmail'
            ? '<button class="secondary" data-summary>Preview summary draft</button>'
            : key === 'googleSheets'
              ? '<button class="secondary" data-sheets-check>Check configuration</button>'
              : '<button class="secondary" data-bridge-info>Execution details</button>'}
        </div>
      `).join('')}
    </div>
    <div class="callout" style="margin-top:15px">
      <strong>Nothing here is simulated.</strong>
      The status reflects available local member workspaces and server configuration.
      A proposed connector is not shown as connected until credentials and a real service check succeed.
    </div>`;
}

function render() {
  renderDashboard();
  renderEmployees();
  renderAssign();
  renderMonitor();
  renderReports();
  renderManager();
  renderIntegrations();
}

async function refreshState() {
  try {
    state = await api('/api/state');

    // Keep the task form mounted while background polling updates project data.
    // Rebuilding the Assign view every 12 seconds clears anything the user is typing.
    if (location.hash === '#assign') {
      // Build the task form on first load, but leave it mounted on later polls
      // so background refreshes cannot clear text the user is entering.
      if (!byId('task-form')) renderAssign();
      renderDashboard();
      renderEmployees();
      renderMonitor();
      renderReports();
      renderManager();
      renderIntegrations();
    } else {
      render();
    }

    byId('last-updated').textContent = new Date().toLocaleTimeString();
  } catch (error) {
    showBanner(`Could not read project data: ${error.message}`, 'error');
  }
}

function modal(html) {
  byId('modal-content').innerHTML = html;
  byId('modal').classList.remove('hidden');
}

function closeModal() {
  byId('modal').classList.add('hidden');
}

async function openEmployee(slug) {
  const e = state.employees.find(item => item.slug === slug);
  if (!e) return;

  modal(`
    <div class="detail-title">
      <span class="emp-avatar">${initials(e.name)}</span>
      <div><h2>${esc(e.name)}</h2><p>${esc(e.role)} · ${statusPill(e.dashboardStatus || e.status)}</p></div>
    </div>
    <div class="detail-section">
      <h3>Role and responsibilities</h3>
      <p>${esc(e.responsibilities || e.role)}</p>
    </div>
    <div class="detail-section">
      <h3>Configuration</h3>
      <p>Version ${esc(e.version)} · ${e.routines.length} configured routines · ${e.connectionCapabilities.length} declared capability connections.
      These are configuration declarations, not proof that provider accounts are connected.</p>
      <p style="margin-top:8px">Dashboard task routing: ${esc(e.dashboardStatus || e.status)}.</p>
      <p style="margin-top:8px">Personal workspace: ${esc(e.workspaceStatus || 'Not installed')} at ${esc(e.memberWorkspace || 'no path configured')}.</p>
      <p style="margin-top:8px">A configured role and its routine files do not mean its separate scheduled workspace or provider accounts have been installed.</p>
    </div>
    <div class="detail-section">
      <h3>Configured routines</h3>
      ${e.routines.map(r => `
        <div class="routine-row">
          <strong>${esc(r.id)}</strong><span>${esc(r.days)}</span>
          <span>${esc(r.budget)}</span><span>${esc(r.fire)}</span>
        </div>
      `).join('')}
    </div>
    <div class="detail-section">
      <h3>Recent run records</h3>
      ${e.recentRuns.length ? e.recentRuns.map(r => `
        <div class="routine-row">
          <strong>${esc(r.routine || 'Routine')}</strong>
          <span>${esc(r.status || 'unknown')}</span>
          <span>${esc(fmtDate(r.end || r.start))}</span>
          <span>${esc((r.outputs || []).join(', ').slice(0, 100))}</span>
        </div>
      `).join('') : '<p>No member run records found.</p>'}
    </div>`);
}

function openTask(id) {
  const t = state.tasks.find(item => item.id === id);
  if (!t) return;

  modal(`
    <div class="detail-title">
      <span class="emp-avatar">↗</span>
      <div><h2>${esc(t.title || t.description)}</h2><p>${esc(t.employee || t.employeeName)} · ${statusPill(t.status)}</p></div>
    </div>
    <div class="detail-section">
      <h3>Execution timeline</h3>
      <p>Created: ${esc(fmtDate(t.createdAt || t.timestamp))} · Started: ${esc(fmtDate(t.startedAt))} · Finished: ${esc(fmtDate(t.finishedAt))}</p>
      <p>Execution result: ${esc(t.executionStatus || 'Not recorded')} · Google Sheets sync: ${esc(t.sheetSyncStatus || 'Not applicable')}</p>
    </div>
    <div class="detail-section">
      <h3>Routine</h3>
      <p>${esc(t.routineId || 'Source board card')}</p>
    </div>
    ${t.output ? `<div class="detail-section"><h3>Output artifact</h3><p>${esc(t.output)}</p></div>` : ''}
    <div class="detail-section">
      <h3>Actual output</h3>
      ${t.output
        ? `<div class="friendly-output">${friendlyMarkdown(t.output)}</div>`
        : `<p>${esc(t.detail || 'This task is saved in your task ledger. Its full AI answer was not stored in Google Sheets.')}</p>`}
      ${t.source === 'Google Sheets' ? '<p class="helper">Recovered from Google Sheets. The ledger keeps task details and status, but may not contain the full AI response.</p>' : ''}
    </div>
    ${t.sheetSyncError ? `<div class="detail-section"><h3>Google Sheets sync issue</h3><pre class="result-box">${esc(t.sheetSyncError)}</pre></div>` : ''}
    ${t.error ? `<div class="detail-section"><h3>Execution or reporting error</h3><pre class="result-box">${esc(t.error)}</pre></div>` : ''}
    ${t.runRecord ? `<div class="detail-section"><h3>Matching employee run record</h3><pre class="result-box">${esc(JSON.stringify(t.runRecord, null, 2))}</pre></div>` : ''}`);
}

async function openReport(name) {
  try {
    const report = await api('/api/reports/' + encodeURIComponent(name));
    modal(`
      <div class="detail-title">
        <span class="report-icon">▤</span>
        <div><h2>${esc(report.title)}</h2><p>${esc(report.path)} · ${esc(report.employee)}</p></div>
      </div>
      ${report.format === 'pdf' ? `
        <p>This report opens in the browser PDF viewer, where you can print it.</p>
        <div class="report-actions">
          <a class="secondary" href="/api/reports/${encodeURIComponent(report.id)}/pdf?download=1">Download PDF</a>
          <button class="primary" data-print-report="${esc(report.id)}">Print</button>
        </div>
      ` : `<pre class="report-content">${esc(report.content)}</pre>`}`);
  } catch (error) {
    showBanner(error.message, 'error');
  }
}

async function showSummary() {
  try {
    const summary = await api('/api/daily-summary');

    modal(`
      <div class="detail-title">
        <span class="report-icon">✉</span>
        <div><h2>Daily summary draft</h2><p>${esc(summary.status)} · not sent</p></div>
      </div>
      <pre class="report-content">${esc(summary.content)}</pre>
      <div class="form-actions"><button class="secondary" id="copy-summary">Copy draft</button></div>`);

    byId('copy-summary').onclick = async () => {
      await navigator.clipboard.writeText(summary.content);
      showBanner('Summary draft copied to clipboard. It was not emailed.');
    };
  } catch (error) {
    showBanner(error.message, 'error');
  }
}

document.addEventListener('click', event => {
  const go = event.target.closest('[data-go]');
  if (go) {
    location.hash = '#' + go.dataset.go;
    return;
  }

  const employee = event.target.closest('[data-employee]');
  if (employee) {
    openEmployee(employee.dataset.employee);
    return;
  }

  const report = event.target.closest('[data-report]');
  if (report) {
    openReport(report.dataset.report);
    return;
  }

  const printReport = event.target.closest('[data-print-report]');
  if (printReport) {
    const reportId = encodeURIComponent(printReport.dataset.printReport);
    window.open(`/api/reports/${reportId}/pdf`, '_blank', 'noopener');
    return;
  }

  const task = event.target.closest('[data-task]');
  if (task) {
    openTask(task.dataset.task);
    return;
  }

  if (event.target.closest('[data-summary]')) {
    showSummary();
    return;
  }

  if (event.target.closest('[data-refresh]')) {
    refreshState();
    return;
  }

  if (event.target.closest('[data-sheets-check]')) {
    api('/api/integrations/sheets/check', { method: 'POST' })
      .then(result => {
        showBanner(result.detail, 'info');
        refreshState();
      })
      .catch(e => showBanner(e.message, 'error'));
    return;
  }

  if (event.target.closest('[data-bridge-info]')) {
    showBanner(state.integrations.codex.detail, 'info');
  }
});

function route() {
  const id = (location.hash || '#dashboard').slice(1);

  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));

  const active = byId('view-' + id) || byId('view-dashboard');
  active.classList.remove('hidden');

  document.querySelectorAll('.nav-item').forEach(a =>
    a.classList.toggle('active', a.dataset.view === id)
  );

  byId('crumb').textContent = ({
    dashboard: 'Dashboard',
    employees: 'AI Employees',
    assign: 'Assign tasks',
    monitor: 'Task monitor',
    reports: 'Reports',
    manager: 'Project manager',
    integrations: 'Integrations'
  })[id] || 'Dashboard';
}

byId('navigation').addEventListener('click', event => {
  const link = event.target.closest('a');
  if (link) {
    event.preventDefault();
    location.hash = '#' + link.dataset.view;
  }
});

window.addEventListener('hashchange', route);
byId('refresh').addEventListener('click', refreshState);
byId('close-modal').addEventListener('click', closeModal);

byId('modal').addEventListener('click', event => {
  if (event.target === byId('modal')) closeModal();
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeModal();
});

setInterval(() => {
  if (!document.hidden) refreshState();
}, 12000);

route();
refreshState();
