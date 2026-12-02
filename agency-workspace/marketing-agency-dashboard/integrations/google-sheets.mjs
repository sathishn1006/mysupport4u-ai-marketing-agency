const ENDPOINT_ENV = 'AGENCY_SHEETS_WEBAPP_URL';
const SECRET_ENV = 'AGENCY_SHEETS_SHARED_SECRET';
let health = { status: 'Not configured', detail: 'Set the server-side Apps Script URL and shared secret to enable task logging.' };
let preflightPassed = false;

function settings() {
  const url = process.env[ENDPOINT_ENV]?.trim();
  const secret = process.env[SECRET_ENV];
  if (!url || !secret) throw new Error('Google Sheets logging is not configured. Set AGENCY_SHEETS_WEBAPP_URL and AGENCY_SHEETS_SHARED_SECRET before starting the dashboard.');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Google Apps Script URL is invalid.'); }
  if (parsed.protocol !== 'https:' || !['script.google.com', 'script.googleusercontent.com'].includes(parsed.hostname)) throw new Error('Google Apps Script URL must use HTTPS on a Google Apps Script host.');
  return { url: parsed.toString(), secret };
}

async function request(operation, task = null) {
  const { url, secret } = settings();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(url, {
      method: 'POST', redirect: 'follow', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        operation, sharedSecret: secret,
        ...(task ? {
          taskId: task.id,
          timestamp: task.startedAt || task.createdAt,
          agentName: task.employeeName,
          taskPerformed: task.description,
          outputStatus: operation === 'create' ? 'Running' : task.executionStatus,
          executionDetail: task.error || ''
        } : {})
      })
    });
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Google Sheets endpoint timed out. The task was not marked as synced.');
    throw new Error('Could not reach the Google Sheets endpoint. Check the URL and network connection.');
  } finally { clearTimeout(timer); }
  if (!response.ok) throw new Error(`Google Sheets endpoint returned HTTP ${response.status}.`);
  let result;
  try { result = await response.json(); } catch { throw new Error('Google Sheets endpoint returned an invalid response.'); }
  if (!result || result.ok !== true) throw new Error(result?.error || 'Google Sheets endpoint rejected the request.');
  return result;
}

export async function checkGoogleSheets() {
  try {
    const result = await request('validate');
    preflightPassed = true;
    health = { status: 'Connected', detail: result.detail || 'Apps Script endpoint and Task Ledger were validated without writing a row.' };
    return { ...health, ready: true };
  } catch (error) {
    health = { status: settingsAvailable() ? 'Unavailable' : 'Not configured', detail: error.message };
    throw error;
  }
}

function settingsAvailable() { return Boolean(process.env[ENDPOINT_ENV]?.trim() && process.env[SECRET_ENV]); }

export function googleSheetsStatus() {
  if (!settingsAvailable()) return { status: 'Not configured', detail: 'Set AGENCY_SHEETS_WEBAPP_URL and AGENCY_SHEETS_SHARED_SECRET on the server. No credentials are sent to the browser.' };
  return { ...health, status: health.status === 'Not configured' ? 'Configured, not verified' : health.status };
}

export async function createTaskRecord(task) {
  if (!preflightPassed) throw new Error('Run the read-only Google Sheets configuration check before starting a task.');
  try {
    const result = await request('create', task);
    health = { status: 'Connected', detail: 'Task Ledger accepted a task record.' };
    return result;
  } catch (error) { health = { status: 'Unavailable', detail: error.message }; throw error; }
}

export async function updateTaskRecord(task) {
  try {
    const result = await request('update', task);
    health = { status: 'Connected', detail: 'Task Ledger recorded the task outcome.' };
    return result;
  } catch (error) { health = { status: 'Unavailable', detail: error.message }; throw error; }
}
