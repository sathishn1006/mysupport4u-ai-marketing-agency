
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, readdir, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import {
  resolve,
  join,
  extname,
  basename,
  relative,
  isAbsolute,
  sep
} from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  checkGoogleSheets,
  createTaskRecord,
  googleSheetsStatus,
  updateTaskRecord
} from './integrations/google-sheets.mjs';

const APP_DIR = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(APP_DIR, '..', '..');
const PUBLIC = join(APP_DIR, 'public');
const DATA = join(APP_DIR, 'data');
const TASKS = join(DATA, 'tasks.jsonl');

const PORT = Number(
  process.env.PORT || process.env.AGENCY_DASHBOARD_PORT || 4173
);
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

const MEMBER_ROOTS = {
  'ad-manager-employee': 'agency-workspace/employee-workspaces/ad-manager-employee',
  'chief-of-staff': 'agency-workspace/chief-of-staff',
  'customer-satisfaction-employee': 'agency-workspace/employee-workspaces/customer-satisfaction-employee',
  'gtm-engineer': 'employees/gtm-engineer',
  'sales-employee': 'agency-workspace/employee-workspaces/sales-employee',
  'seo-employee': 'agency-workspace/employee-workspaces/seo-employee',
  'social-media-employee': 'agency-workspace/employee-workspaces/social-media-employee',
  'web-dev-employee': 'agency-workspace/employee-workspaces/web-dev-employee'
};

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

  if (
    rel === '..' ||
    rel.startsWith('..' + sep) ||
    isAbsolute(rel)
  ) {
    throw new Error('Path outside project root');
  }

  return abs;
}

async function readJsonl(path) {
  const raw = await maybe(path);

  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap(line => {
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

  for (const task of snapshots) {
    latest.set(task.id, task);
  }

  return [...latest.values()];
}

async function listReports() {
  const paths = [
    [
      'C-001 Latvia SMB market research',
      'employees/gtm-engineer/research/mysupport4u-latvia-smb-market-brief.md',
      'Market research',
      'GTM Engineer'
    ],
    [
      'Chief of Staff daily brief',
      'agency-workspace/chief-of-staff/brief-latest.md',
      'Project brief',
      'Chief of Staff'
    ],
    [
      'Chief of Staff dated brief',
      'agency-workspace/chief-of-staff/briefs/brief-2026-11-04.md',
      'Project brief',
      'Chief of Staff'
    ]
  ];

  return paths
    .filter(([, path]) => existsSync(withinRoot(path)))
    .map(([title, path, type, employee]) => ({
      title,
      path,
      type,
      employee
    }));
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
      status: !runtime
        ? 'Configuration only'
        : hasBoard || hasRunlog
          ? 'Workspace active'
          : 'Installed, setup pending',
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
  const [employees, tasks, reports, codex] = await Promise.all([
    getEmployees(),
    appTasks(),
    listReports(),
    codexStatus()
  ]);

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
    tasks: statuses,
    reports,
    activity: await getActivity(employees, tasks),
    integrations: {
      codex,
      googleSheets: googleSheetsStatus(),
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
  const result = await invokeCodex(
    ['--version'],
    '',
    ROOT,
    5000
  );

  if (result.code === 0) {
    const version =
      result.output.trim().split(/\r?\n/).at(-1) || 'Codex CLI';

    return {
      status: 'Ready',
      detail: `${version}. Local Codex CLI is available for employee execution.`
    };
  }

  const detail =
    result.error || `Codex CLI exited with code ${result.code}.`;

  return {
    status: 'Unavailable',
    detail: `Local Codex CLI check failed: ${detail}`
  };
}

async function runTask(task, employee, routine) {
  const memberRoot = withinRoot(MEMBER_ROOTS[employee.slug]);
  const skill = withinRoot(
    `employees/${employee.slug}/routines/${routine.id}/SKILL.md`
  );
  const employeeKit = withinRoot(`employees/${employee.slug}`);

  task.startedAt = new Date().toISOString();
  task.updatedAt = task.startedAt;
  task.executionStatus = 'Not started';

  try {
    await createTaskRecord(task);
    task.sheetSyncStatus = 'synced';
  } catch (error) {
    task.status = 'Failed';
    task.executionStatus = 'Not started';
    task.sheetSyncStatus = 'failed';
    task.error =
      `Employee execution was not started because the Google Sheets start record could not be confirmed: ${error.message}`;
    task.finishedAt = new Date().toISOString();
    task.updatedAt = task.finishedAt;
    await persist(task);
    return;
  }

  task.status = 'Running';
  task.executionStatus = 'Running';
  task.updatedAt = new Date().toISOString();
  await persist(task);

  const prompt = [
    'You are the configured AI Employee in this repository. Execute only the selected routine and task below.',
    `Employee configuration: ${join(employeeKit, 'employee.json')}`,
    `Employee role instructions: ${join(employeeKit, 'ROLE.md')}`,
    `Routine instructions: ${skill}`,
    `Member workspace: ${MEMBER_ROOTS[employee.slug]}`,
    'Read the repository and member AGENTS.md, CONTRACT.md, RELEASES.md, and routine SKILL.md first. Follow them. Do not send messages, publish, spend, contact people, or make external commitments. Do not claim completion unless the configured routine records its actual result. Work only inside the member workspace. If prerequisites or permissions are unavailable, stop and report the concrete blocker.',
    `Task description from the dashboard user:\n${task.description}`,
    'Return a concise account of actual work and any blocker. The dashboard will independently inspect the member run log.'
  ].join('\n\n');

  const result = await invokeCodex(
    [
      'exec',
      '--ephemeral',
      '--sandbox',
      'workspace-write',
      '-C',
      memberRoot,
      '--color',
      'never',
      '--json',
      '-'
    ],
    prompt,
    memberRoot
  );

  task.finishedAt = new Date().toISOString();
  task.updatedAt = task.finishedAt;
  task.output = result.output.slice(-25000);
  task.error = result.error || '';

  const log = await readJsonl(join(memberRoot, 'runlog.jsonl'));

  const matching = log.filter(
    row =>
      row.routine === routine.id &&
      Date.parse(row.start || row.end || 0) >= Date.parse(task.startedAt)
  );

  task.runRecord = matching.at(-1) || null;

  if (
    result.code === 0 &&
    task.runRecord &&
    ['ok', 'completed'].includes(
      String(task.runRecord.status).toLowerCase()
    )
  ) {
    task.executionStatus = 'Completed';
  } else {
    task.executionStatus = 'Failed';
    task.error =
      task.error ||
      (
        result.code !== 0
          ? `Codex CLI exited with code ${result.code}.`
          : 'No successful matching run record was written by the employee routine.'
      );
  }

  try {
    await updateTaskRecord(task);
    task.status = task.executionStatus;
    task.sheetSyncStatus = 'synced';
    task.sheetSyncError = '';
  } catch (error) {
    task.status = 'Sheet Sync Failed';
    task.sheetSyncStatus = 'retry_pending';
    task.sheetSyncError = error.message;
    task.error = [
      task.error,
      `Google Sheets final status update is pending: ${error.message}`
    ].filter(Boolean).join('\n');
  }

  await persist(task);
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

async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/api/state') {
    return send(res, 200, await snapshot());
  }

  if (
    req.method === 'GET' &&
    url.pathname.startsWith('/api/reports/')
  ) {
    const name = decodeURIComponent(
      url.pathname.slice('/api/reports/'.length)
    );

    const report = (await listReports()).find(
      item => basename(item.path) === name
    );

    if (!report) {
      return send(res, 404, { error: 'Report not found.' });
    }

    return send(res, 200, {
      ...report,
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

  // Public cloud deployment: task execution remains disabled until
  // a secure cloud execution bridge and authentication are configured.
  if (
    req.method === 'POST' &&
    url.pathname === '/api/tasks'
  ) {
    return send(res, 403, {
      error: 'Cloud task execution is not enabled yet. Task assignment is temporarily disabled.'
    });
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
    return send(
      res,
      200,
      (await snapshot()).integrations
    );
  }

  if (req.method === 'GET') {
    const path =
      url.pathname === '/'
        ? '/index.html'
        : decodeURIComponent(url.pathname);

    if (path.includes('..') || path.includes('\\')) {
      return send(
        res,
        400,
        'Invalid path',
        'text/plain; charset=utf-8'
      );
    }

    try {
      const body = await text(join(PUBLIC, path.slice(1)));

      return send(
        res,
        200,
        body,
        mime[extname(path)] || 'application/octet-stream'
      );
    } catch {
      return send(
        res,
        404,
        'Not found',
        'text/plain; charset=utf-8'
      );
    }
  }

  return send(res, 405, {
    error: 'Method not allowed.'
  });
}

await mkdir(DATA, { recursive: true });

const server = createServer((req, res) => {
  handle(req, res).catch(error =>
    send(res, 500, { error: error.message })
  );
});

server.listen(PORT, HOST, () => {
  console.log(
    `MySupport4U dashboard listening on ${HOST}:${PORT}`
  );
});

setInterval(() => {
  retryPendingSheetUpdates().catch(() => {});
}, 30000).unref();
