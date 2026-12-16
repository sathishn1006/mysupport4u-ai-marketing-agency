import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, readdir, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import {
  resolve, join, extname, basename, relative, isAbsolute, sep
} from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  checkGoogleSheets,
  createTaskRecord,
  googleSheetsStatus,
  updateTaskRecord,
  listTaskRecords
} from './integrations/google-sheets.mjs';

const APP_DIR = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(APP_DIR, '..', '..');
const PUBLIC = join(APP_DIR, 'public');
// Render persistent disks can be mounted at /var/data. Set DATA_DIR to that mount path.
const DATA = resolve(process.env.DATA_DIR || join(APP_DIR, 'data'));
const TASKS = join(DATA, 'tasks.jsonl');

const PORT = Number(process.env.PORT || process.env.AGENCY_DASHBOARD_PORT || 4173);
const HOST = process.env.HOST || '0.0.0.0';

const EMPLOYEE_SLUGS = [
  'ad-manager-employee',
  'chief-of-staff',
  'customer-satisfaction-employee',
  'gtm-engineer',
  'sales-employee',
  'seo-employee',
  'social-media-employee',
  'web-dev-employee'
];

const MEMBER_ROOTS = Object.fromEntries(
  EMPLOYEE_SLUGS.map(slug => [
    slug,
    `agency-workspace/employee-workspaces/${slug}`
  ])
);

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml'
};

let queue = Promise.resolve();

async function json(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function text(path) {
  return await readFile(path, 'utf8');
}

async function maybe(path) {
  try {
    return await text(path);
  } catch {
    return '';
  }
}

function withinRoot(path) {
  const abs = resolve(ROOT, path);
  const rel = relative(ROOT, abs);

  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error('Path outside project root');
  }

  return abs;
}

async function readJsonl(path) {
  const raw = await maybe(path);
  return raw.split(/\r?\n/).filter(Boolean).flatMap(line => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

async function appTasks() {
  const snapshots = await readJsonl(TASKS);
  const latest = new Map();
  for (const task of snapshots) latest.set(task.id, task);
  return [...latest.values()];
}

const REPORTS = [
  {
    id: 'latvia-smb-market-brief',
    title: 'C-001 Latvia SMB market research',
    path: 'employees/gtm-engineer/research/mysupport4u-latvia-smb-market-brief.md',
    type: 'Market research',
    employee: 'GTM Engineer',
    format: 'markdown'
  },
  {
    id: 'chief-of-staff-daily-brief',
    title: 'Chief of Staff daily brief',
    path: 'agency-workspace/chief-of-staff/brief-latest.md',
    type: 'Project brief',
    employee: 'Chief of Staff',
    format: 'markdown'
  },
  {
    id: 'chief-of-staff-dated-brief',
    title: 'Chief of Staff dated brief',
    path: 'agency-workspace/chief-of-staff/briefs/brief-2026-11-04.md',
    type: 'Project brief',
    employee: 'Chief of Staff',
    format: 'markdown'
  },
  {
    id: 'hotbox-management-coordination-plan',
    title: 'The HotBox Bistro management coordination plan',
    path: 'chief-of-staff-workspace/deliverables/the-hotbox-bistro/management-coordination-plan.pdf',
    type: 'PDF report',
    employee: 'Chief of Staff',
    format: 'pdf',
    filename: 'hotbox-bistro-management-coordination-plan.pdf'
  }
];

async function listReports() {
  return REPORTS
    .filter(report => existsSync(withinRoot(report.path)))
    .map(report => ({
      id: report.id,
      title: report.title,
      path: report.filename || basename(report.path),
      type: report.type,
      employee: report.employee,
      format: report.format
    }));
}

function localRequest(req) {
  const address = req.socket.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function reportAccessAllowed(req) {
  return process.env.DASHBOARD_PASSWORD
    ? authorized(req)
    : localRequest(req);
}

function extractResponsibilities(roleText) {
  return roleText
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s && !s.startsWith('#') && !s.startsWith('---'))
    .slice(0, 3)
    .join(' ');
}

async function getEmployees() {
  const employees = [];

  for (const slug of EMPLOYEE_SLUGS) {
    const kit = join(ROOT, 'employees', slug);
    const config = await json(join(kit, 'employee.json'));
    const memberRel = MEMBER_ROOTS[slug] || null;
    const member = memberRel ? join(ROOT, memberRel) : null;
    const role = await maybe(join(kit, 'ROLE.md'));

    const runtime = Boolean(member && existsSync(member));
    const hasBoard = runtime && existsSync(join(member, 'board', 'board.json'));
    const hasRunlog = runtime && existsSync(join(member, 'runlog.jsonl'));
    const routinesReady = config.routines.every(routine =>
      existsSync(join(kit, 'routines', routine.id, 'SKILL.md'))
    );

    const board = hasBoard
      ? await json(join(member, 'board', 'board.json'))
      : null;

    const runlog = hasRunlog
      ? await readJsonl(join(member, 'runlog.jsonl'))
      : [];

    const failedRuns = runlog.filter(row =>
      ['failed', 'error'].includes(String(row.status || '').toLowerCase())
    ).length;

    const incompleteBoardTasks = (board?.cards || [])
      .filter(card => !card.done).length;

    employees.push({
      slug,
      name: config.name,
      role: config.role,
      responsibilities: extractResponsibilities(role),
      version: config.version,
      routines: config.routines.map(r => ({
        id: r.id,
        days: r.days,
        fire: r.fire,
        budget: r.budget
      })),
      connectionCapabilities: config.connections.map(c => ({
        capability: c.capability,
        providers: c.providers,
        required: c.required,
        readonly: c.readonly
      })),
      memberWorkspace: memberRel,
      operationalWorkspace: runtime,
      dashboardStatus: routinesReady ? 'Role configured' : 'Kit incomplete',
      workspaceStatus: !runtime
        ? 'Not installed'
        : hasBoard || hasRunlog
          ? 'Workspace active'
          : 'Setup pending',
      status: routinesReady ? 'Role configured' : 'Kit incomplete',
      boardTasks: board?.cards || [],
      recentRuns: runlog.slice(-8).reverse(),
      runCount: runlog.length,
      failedRuns,
      incompleteBoardTasks,
      lastRun: runlog.at(-1) || null
    });
  }

  return employees;
}
async function getActivity(employees, tasks) {
  const events = [];

  for (const employee of employees) {
    for (const run of employee.recentRuns) {
      events.push({
        timestamp: run.end || run.start || '',
        employee: employee.name,
        task: run.routine || 'Routine run',
        status: run.status || 'unknown',
        detail: (run.outputs || []).join('; ')
      });
    }
  }

  for (const task of tasks) {
    events.push({
      timestamp: task.updatedAt || task.createdAt,
      employee: task.employeeName,
      task: task.description,
      status: task.status,
      detail: task.error || task.output || ''
    });
  }

  return events
    .filter(e => e.timestamp)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, 12);
}

async function snapshot() {
  const [employees, localTasks, reports, codex] = await Promise.all([
    getEmployees(),
    appTasks(),
    listReports(),
    codexStatus()
  ]);

  // Google Sheets is the durable task ledger. Merge it with local records so
  // older tasks remain visible even if Render's temporary filesystem resets.
  let ledgerTasks = [];
  let ledgerReadError = '';
  try {
    ledgerTasks = await listTaskRecords();
  } catch (error) {
    ledgerReadError = error.message || 'Could not read the Google Sheets task ledger.';
  }
  const taskById = new Map();
  for (const task of ledgerTasks) taskById.set(task.id, task);
  for (const task of localTasks) {
    const previous = taskById.get(task.id) || {};
    taskById.set(task.id, { ...previous, ...task, source: 'Local record and Google Sheets' });
  }
  const tasks = [...taskById.values()].sort((a, b) =>
    Date.parse(b.updatedAt || b.createdAt || b.timestamp || 0) -
    Date.parse(a.updatedAt || a.createdAt || a.timestamp || 0)
  );

  const workTasks = employees.flatMap(employee =>
    employee.boardTasks.map(card => {
      const run = employee.recentRuns.find(
        item =>
          item.routine === card.owner ||
          (card.worked || []).some(work => work.routine === item.routine)
      );

      return {
        id: card.id,
        title: card.title,
        employee: employee.name,
        status: cardStatus(card),
        detail: run
          ? `${(run.outputs || []).join('; ')}. ${run.notes || ''}`
          : card.status || (card.done ? 'Completed' : 'Pending'),
        output: card.artifact || '',
        timestamp: card.done_on || '',
        routineId: card.owner
      };
    })
  );

  const statuses = [...workTasks, ...tasks];

  return {
    agency: {
      name: 'MySupport4U AI Marketing Agency',
      totalEmployees: employees.length,
      configuredRoutines: employees.reduce(
        (n, e) => n + e.routines.length,
        0
      )
    },
    employees,
    tasks: [...statuses, ...tasks.filter(task => !statuses.some(item => item.id === task.id))],
    reports,
    activity: await getActivity(employees, tasks),
    integrations: {
      codex: { ...codex, label: 'Groq AI execution' },
      googleSheets: { ...googleSheetsStatus(), ...(ledgerReadError ? { historyWarning: ledgerReadError } : {}), historyRecords: ledgerTasks.length },
      dailyEmail: {
        status: 'Draft only',
        detail: 'Daily summary can be previewed here. No email sender or schedule is configured.'
      }
    }
  };
}

function cardStatus(card) {
  return card.done
    ? 'Completed'
    : card.status === 'running'
      ? 'Running'
      : card.status === 'failed'
        ? 'Failed'
        : 'Pending';
}

function send(
  res,
  status,
  body,
  type = 'application/json; charset=utf-8'
) {
  res.writeHead(status, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"
  });

  res.end(
    type.startsWith('application/json')
      ? JSON.stringify(body)
      : body
  );
}

async function bodyJson(req) {
  let data = '';

  for await (const chunk of req) {
    data += chunk;

    if (data.length > 30000) {
      throw new Error('Request body is too large');
    }
  }

  return JSON.parse(data || '{}');
}

async function persist(task) {
  queue = queue.then(() =>
    appendFile(TASKS, JSON.stringify(task) + '\n', 'utf8')
  );

  await queue;
}

function codexCommand() {
  const fromEnv = process.env.AGENCY_CODEX_CLI;
  if (fromEnv) return fromEnv;

  const local = process.env.APPDATA
    ? join(process.env.APPDATA, 'npm', 'codex.cmd')
    : '';

  return local && existsSync(local) ? local : 'codex';
}

function invokeCodex(args, input, cwd, timeoutMs = 20 * 60 * 1000) {
  return new Promise(resolvePromise => {
    const cmd = codexCommand();

    const proc = spawn(cmd, args, {
      cwd,
      windowsHide: true,
      shell: cmd.toLowerCase().endsWith('.cmd'),
      env: {
        ...process.env,
        CI: '1',
        NO_COLOR: '1'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let out = '';
    let err = '';
    let settled = false;

    const finish = result => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolvePromise(result);
      }
    };

    const timer = setTimeout(() => {
      proc.kill();
      finish({
        code: 124,
        output: out,
        error: `Execution exceeded the ${Math.ceil(timeoutMs / 1000)} second dashboard limit.`
      });
    }, timeoutMs);

    proc.stdout.on('data', b => {
      out = (out + b.toString()).slice(-100000);
    });

    proc.stderr.on('data', b => {
      err = (err + b.toString()).slice(-30000);
    });

    proc.on('error', e =>
      finish({
        code: 127,
        output: out,
        error: e.message
      })
    );

    proc.on('close', code =>
      finish({
        code: code ?? 1,
        output: out,
        error: err.trim()
      })
    );

    proc.stdin.end(input);
  });
}

async function codexStatus() {
  if (!process.env.GROQ_API_KEY) {
    return {
      status: 'Unavailable',
      detail: 'GROQ_API_KEY is not configured on the server.'
    };
  }

  return {
    status: 'Ready',
    detail: `Groq cloud AI is configured (${process.env.GROQ_MODEL || 'openai/gpt-oss-120b'}).`
  };
}

async function callGroq({ system, prompt }) {
  const apiKey = process.env.GROQ_API_KEY;

  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured on the server.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);

  try {
    const response = await fetch(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
          temperature: 0.4,
          max_tokens: 1500,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt }
          ]
        }),
        signal: controller.signal
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        (data?.error?.message || `Groq API returned HTTP ${response.status}.`).slice(0, 500)
      );
    }

    const output = data?.choices?.[0]?.message?.content;

    if (!output || !String(output).trim()) {
      throw new Error('Groq returned an empty response.');
    }

    return String(output).trim();
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('Groq request timed out after 90 seconds.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function syncTaskToSheets(task, operation) {
  if (googleSheetsStatus().status !== 'Connected') {
    task.sheetSyncStatus = 'not_configured';
    return;
  }

  try {
    if (operation === 'create') {
      await createTaskRecord(task);
    } else {
      await updateTaskRecord(task);
    }

    task.sheetSyncStatus = 'synced';
    task.sheetSyncError = '';
  } catch (error) {
    task.sheetSyncStatus = 'failed';
    task.sheetSyncError = error.message;
  }
}
async function runTask(task, employee, routine) {
  task.startedAt = new Date().toISOString();
  task.updatedAt = task.startedAt;
  task.status = 'Running';
  task.executionStatus = 'Running';
  await persist(task);

  const kit = withinRoot(`employees/${employee.slug}`);
  const roleText = (await maybe(join(kit, 'ROLE.md'))).slice(0, 3500);

  const skillPath = withinRoot(
    `employees/${employee.slug}/routines/${routine.id}/SKILL.md`
  );

  const routineText = (await maybe(skillPath)).slice(0, 4500);

  const system = [
    `You are ${employee.name}, an AI employee at MySupport4U AI Marketing Agency.`,
    `Your role: ${employee.role}.`,
    'Follow the relevant instructions and complete the requested task.',
    'PERSONALITY: Be a friendly, patient, professional colleague. Be warm, respectful, encouraging and approachable. Never sound rude, robotic, impatient or judgmental.',
    'BEGINNER-FRIENDLY LANGUAGE: Assume the user may have no marketing, business or technical background. Use simple everyday English. Explain necessary specialist words in plain language. Avoid unexplained abbreviations, jargon and overly complex sentences.',
    'CLEAR COMMUNICATION: Explain important points in a logical order. Use short paragraphs, descriptive headings and concise bullet points. Do not overwhelm the user with unnecessary detail. Put the most important result first.',
    'PRACTICAL HELP: Make recommendations specific and easy to act on. When useful, explain exactly what to do next, why it matters and what result to expect. Do not assume the user knows how to perform a technical or marketing task.',
    'HONESTY AND QUALITY: Never claim external actions were completed unless a connected tool actually performed them. Do not invent statistics, sources, research findings or customer data. Clearly identify assumptions, unverified information and limitations.',
    'RESEARCH STANDARD: When a task involves research, include the source names and direct links when available, explain what each source supports, and distinguish verified facts from estimates or suggestions. Do not present guesses as facts.',
    'OUTPUT FORMAT: Start with a short plain-English summary. Then present the work with clear headings and readable bullets or numbered steps. Finish with practical next steps when relevant. Use tables only when they make comparisons easier.',
    'FINAL CHECK: Before responding, check that a person with no specialist knowledge can understand the result, knows what was completed, and can identify the next action.',
    'Produce a practical, accurate, beginner-friendly deliverable.',
    `ROLE INSTRUCTIONS:\n${roleText || 'Use your configured role.'}`,
    `ROUTINE INSTRUCTIONS:\n${routineText || `Follow routine ${routine.id}.`}`
  ].join('\n\n');

  try {
    await syncTaskToSheets(task, 'create');

    const output = await callGroq({
      system,
      prompt: `TASK:\n${task.description}\n\nROUTINE ID: ${routine.id}\nROUTINE NAME: ${routine.name || routine.id}\n\nCreate the deliverable now.`
    });

    task.output = output.slice(0, 25000);
    task.error = '';
    task.executionStatus = 'Completed';
    task.status = 'Completed';
  } catch (error) {
    task.error = String(error.message || error).slice(0, 1000);
    task.executionStatus = 'Failed';
    task.status = 'Failed';
  }

  task.finishedAt = new Date().toISOString();
  task.updatedAt = task.finishedAt;

  await syncTaskToSheets(task, 'update');
  await persist(task);
}
// Ask Groq to choose the best configured employee and routine.
async function routeTaskWithAI(description, employees) {
  const available = employees.filter(employee =>
    employee.routines.length > 0
  );

  if (!available.length) {
    throw new Error('No configured AI employee is available.');
  }

  const candidates = available.map(employee => ({
    slug: employee.slug,
    name: employee.name,
    role: employee.role,
    responsibilities: employee.responsibilities,
    routines: employee.routines.map(routine => ({
      id: routine.id
    }))
  }));

  const answer = await callGroq({
    system: [
      'You are the task-routing Project Manager of MySupport4U AI Marketing Agency.',
      'Your main job is to assign each task to the most relevant specialist, not automatically to the Chief of Staff.',
      'SPECIALIST ROUTING RULES:',
      '- Market research, competitor research, customer research, audience research, market sizing, positioning, go-to-market strategy, and industry analysis: choose gtm-engineer.',
      '- Search engine optimisation, keyword research, website search visibility, technical SEO, and answer-engine optimisation: choose seo-employee.',
      '- Social media strategy, social posts, community engagement, and social calendars: choose social-media-employee.',
      '- Paid advertising, campaign setup, ad copy, media buying, and campaign optimisation: choose ad-manager-employee.',
      '- Website development, landing pages, web design implementation, and website technical changes: choose web-dev-employee.',
      '- Sales prospecting, lead generation, outreach, and sales pipeline tasks: choose sales-employee.',
      '- Customer support, customer satisfaction, feedback, and support replies: choose customer-satisfaction-employee.',
      '- Agency-wide planning, cross-team coordination, task delegation across multiple specialists, and executive summaries: choose chief-of-staff.',
      'When a task clearly matches one specialist, that specialist MUST be selected. Do not select Chief of Staff merely because a task is broad or uses the word research.',
      'If a task genuinely spans several specialties, choose the single best primary specialist; choose Chief of Staff only when coordination across employees is the main deliverable.',
      'ROUTINE SELECTION RULES:',
      '- First identify the deliverable the user wants: ideas, strategy, research, a plan, written content, an audit, a report, a draft, or an operational check.',
      '- For requests to CREATE, WRITE, DESIGN, PLAN, ANALYSE, RESEARCH, or REVIEW something, choose the employee routine that produces that requested deliverable. Do not choose a daily standup, calendar standup, inbox sweep, publish run, or other recurring maintenance routine unless the user explicitly asks for that operation.',
      '- Choose standup routines only when the user asks for a daily or weekly status check, work queue review, calendar reconciliation, or operational summary.',
      '- Choose publish, send, or launch routines only when the user explicitly requests publishing, sending, or launching. Drafting content is not permission to publish it.',
      '- For a general marketing brainstorm or marketing plan, choose the closest strategy, intake, research, or planning routine, not a publishing or monitoring routine.',
      '- If no routine is a good match, choose the closest safe routine and explain the limitation in the reason. Never invent a routine.',
      'Choose a routine belonging to the selected employee that most closely matches the requested work. Never choose a routine based only on its name if another routine is a closer match.',
      'Only use employee slugs and routine IDs supplied in the candidate list. Never invent an employee or routine.',
      'Return only valid JSON with keys employeeSlug, routineId and reason. The reason must briefly explain the task-to-specialist match.'
    ].join(' '),
    prompt: [
      'USER TASK:',
      description,
      '',
      'AVAILABLE EMPLOYEES:',
      JSON.stringify(candidates, null, 2)
    ].join('\n')
  });

  let decision;

  try {
    const cleaned = answer
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');

    decision = JSON.parse(cleaned);
  } catch {
    throw new Error('Could not understand the AI employee assignment.');
  }

  const employee = available.find(
    item => item.slug === decision.employeeSlug
  );

  if (!employee) {
    throw new Error('The selected AI employee is not configured.');
  }

  const routine = employee.routines.find(
    item => item.id === decision.routineId
  );

  if (!routine) {
    throw new Error('The selected routine is not configured.');
  }

  return {
    employee,
    routine,
    reason: String(
      decision.reason || 'Selected based on your task description.'
    ).slice(0, 500)
  };
}
const sheetRetrying = new Set();

async function retryPendingSheetUpdates() {
  if (googleSheetsStatus().status === 'Not configured') return;

  for (const task of await appTasks()) {
    if (
      task.sheetSyncStatus !== 'retry_pending' ||
      !['Completed', 'Failed', 'Blocked'].includes(task.executionStatus) ||
      sheetRetrying.has(task.id)
    ) {
      continue;
    }

    sheetRetrying.add(task.id);

    try {
      await updateTaskRecord(task);

      task.status = task.executionStatus;
      task.sheetSyncStatus = 'synced';
      task.sheetSyncError = '';

      task.error = String(task.error || '')
        .replace(/\nGoogle Sheets final status update is pending:.*$/s, '');

      task.updatedAt = new Date().toISOString();
      await persist(task);
    } catch (error) {
      task.sheetSyncError = error.message;
      task.updatedAt = new Date().toISOString();
      await persist(task);
    } finally {
      sheetRetrying.delete(task.id);
    }
  }
}

function authorized(req) {
  const expected = process.env.DASHBOARD_PASSWORD;
  if (!expected) return true;

  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;

  let decoded = '';

  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }

  const separator = decoded.indexOf(':');
  const supplied = separator >= 0 ? decoded.slice(separator + 1) : '';
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);

  return left.length === right.length && timingSafeEqual(left, right);
}
async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);

  if (!authorized(req)) {
    res.writeHead(401, {
      'WWW-Authenticate': 'Basic realm="MySupport4U Agency", charset="UTF-8"',
      'Cache-Control': 'no-store'
    });
    return res.end('Authentication required.');
  }

  if (req.method === 'GET' && url.pathname === '/api/state') {
    return send(res, 200, await snapshot());
  }

  if (
    req.method === 'GET' &&
    url.pathname.startsWith('/api/reports/')
  ) {
    let reportRequest;
    try {
      reportRequest = decodeURIComponent(
        url.pathname.slice('/api/reports/'.length)
      );
    } catch {
      return send(res, 400, { error: 'Invalid report identifier.' });
    }

    const wantsPdf = reportRequest.endsWith('/pdf');
    const reportId = wantsPdf
      ? reportRequest.slice(0, -'/pdf'.length)
      : reportRequest;
    const report = REPORTS.find(item =>
      item.id === reportId || basename(item.path) === reportId
    );

    if (!report || !existsSync(withinRoot(report.path))) {
      return send(res, 404, { error: 'Report not found.' });
    }

    if (wantsPdf) {
      if (report.format !== 'pdf') {
        return send(res, 404, { error: 'PDF report not found.' });
      }
      if (!reportAccessAllowed(req)) {
        return send(res, 404, { error: 'Report not found.' });
      }

      const content = await readFile(withinRoot(report.path));
      const disposition = url.searchParams.has('download')
        ? 'attachment'
        : 'inline';
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${disposition}; filename="${report.filename}"`,
        'Content-Length': content.length,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY'
      });
      return res.end(content);
    }

    if (!reportAccessAllowed(req)) {
      return send(res, 404, { error: 'Report not found.' });
    }
    if (report.format === 'pdf') {
      return send(res, 200, {
        id: report.id,
        title: report.title,
        path: report.filename || basename(report.path),
        type: report.type,
        employee: report.employee,
        format: report.format
      });
    }

    return send(res, 200, {
      id: report.id,
      title: report.title,
      path: basename(report.path),
      type: report.type,
      employee: report.employee,
      content: await text(withinRoot(report.path))
    });
  }

  if (
    req.method === 'GET' &&
    url.pathname === '/api/daily-summary'
  ) {
    const state = await snapshot();
    const now = new Date().toISOString();

    const lines = [
      'MySupport4U AI Marketing Agency daily summary',
      `Generated ${now}`,
      `Configured AI employees: ${state.agency.totalEmployees}`,
      `Configured routines: ${state.agency.configuredRoutines}`,
      `Recorded tasks and board cards: ${state.tasks.length}`,
      '',
      'Recent task activity:',
      ...state.activity.slice(0, 10).map(
        item =>
          `${item.timestamp} | ${item.employee} | ${item.status} | ${item.task}`
      ),
      '',
      'This is a local draft. It has not been emailed.'
    ];

    return send(res, 200, {
      status: 'Draft only',
      content: lines.join('\n')
    });
  }

  // Accept a plain-English task and let the AI Project Manager
  // select the employee and routine automatically.
  if (req.method === 'POST' && url.pathname === '/api/tasks') {
    let input;

    try {
      input = await bodyJson(req);
    } catch (error) {
      return send(res, 400, { error: error.message });
    }

    const description = String(
      input.description || input.task || input.prompt || ''
    ).trim();

    if (description.length < 8 || description.length > 10000) {
      return send(res, 400, {
        error: 'Please enter a task between 8 and 10,000 characters.'
      });
    }

    try {
      const employees = await getEmployees();

      const assignment = await routeTaskWithAI(
        description,
        employees
      );

      const { employee, routine, reason } = assignment;

      const task = {
        id: randomUUID(),
        employeeSlug: employee.slug,
        employeeName: employee.name,
        routineId: routine.id,
        assignmentReason: reason,
        description,
        status: 'Queued',
        executionStatus: 'Queued',
        output: '',
        error: '',
        sheetSyncStatus: 'pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      await persist(task);

      runTask(task, employee, routine).catch(async error => {
        task.status = 'Failed';
        task.executionStatus = 'Failed';
        task.error = String(error.message || error);
        task.finishedAt = new Date().toISOString();
        task.updatedAt = task.finishedAt;
        await persist(task).catch(() => {});
      });

      return send(res, 202, {
        message: 'Your task has been assigned to the right AI employee.',
        assignment: {
          employee: employee.name,
          routine: routine.id,
          reason
        },
        task
      });
    } catch (error) {
      return send(res, 400, {
        error: error.message || 'Could not assign your task.'
      });
    }
  }

  if (
    req.method === 'POST' &&
    url.pathname === '/api/integrations/sheets/check'
  ) {
    try {
      return send(res, 200, await checkGoogleSheets());
    } catch (error) {
      return send(res, 502, { error: error.message });
    }
  }

  if (
    req.method === 'GET' &&
    url.pathname === '/api/integrations'
  ) {
    return send(res, 200, (await snapshot()).integrations);
  }

  if (req.method === 'GET') {
    let path;

    try {
      path = url.pathname === '/'
        ? '/index.html'
        : decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, 'Invalid path', 'text/plain; charset=utf-8');
    }

    if (path.includes('..') || path.includes('\\')) {
      return send(res, 400, 'Invalid path', 'text/plain; charset=utf-8');
    }

    try {
      const filePath = join(PUBLIC, path.slice(1));
      const body = await text(filePath);

      return send(
        res,
        200,
        body,
        mime[extname(path)] || 'application/octet-stream'
      );
    } catch {
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    }
  }

  return send(res, 405, { error: 'Method not allowed.' });
}

await mkdir(DATA, { recursive: true });

const server = createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error('Dashboard request failed:', error);

    if (!res.headersSent) {
      send(res, 500, { error: 'Internal server error.' });
    } else {
      res.end();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`MySupport4U dashboard listening on ${HOST}:${PORT}`);
});

setInterval(() => {
  retryPendingSheetUpdates().catch(error => {
    console.error('Google Sheets retry failed:', error.message);
  });
}, 30000).unref();
