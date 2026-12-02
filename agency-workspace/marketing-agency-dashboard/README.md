# MySupport4U AI Marketing Agency dashboard

This local dashboard reads the existing AI Employee configurations, employee run records, the GTM task board, and project reports. It does not replace the instruction based employee system. Its app owned task submission log lives in `data/tasks.jsonl`.

## Start on Windows

Open PowerShell at the repository root and run:

```powershell
node .\agency-workspace\marketing-agency-dashboard\server.mjs
```

Then open `http://127.0.0.1:4173`. Stop the server with Ctrl+C. Node.js 18 or newer is required. Set `AGENCY_DASHBOARD_PORT` to choose another local port. The server binds only to `127.0.0.1`.

## Google Sheets task logging

The server talks to the Apps Script web app. Browser code never receives the web app URL or shared secret. Set these variables in the PowerShell process that starts the server:

- `AGENCY_SHEETS_WEBAPP_URL`: deployed Apps Script `/exec` URL.
- `AGENCY_SHEETS_SHARED_SECRET`: the same long random value stored in Apps Script Script Properties as `SHARED_SECRET`.

The Apps Script also reads `SPREADSHEET_ID` and `SHEET_TAB` from Script Properties. Set them to the supplied spreadsheet ID and `Task Ledger`. The Apps Script source to paste is `apps-script/TaskLedger.gs`.

Before a task can start, use Integrations, then Check configuration. This performs a read only validation of the endpoint, target tab, and first four headers. It does not edit the spreadsheet. A task is not launched unless the server confirms it created or reused its `Running` row. Once the employee process and matching successful run record resolve, the server updates that row to the actual final status. A final logging error remains visible as `Sheet Sync Failed`, keeps the separate execution result, and is retried by the server. Stable UUID task IDs prevent retries from adding duplicate rows.

The four visible columns remain `Timestamp`, `Agent Name`, `Task Performed`, and `Output Status`. The Apps Script initializes and hides column E as `Internal Task ID` on the first actual task after the read only preflight succeeds. It refuses to write if the visible headers are wrong or column E contains unrelated data.

## Current boundaries

- All eight employee kits now have local folders. GTM Engineer and Chief of Staff have existing board or run history. Six newly installed employee workspaces are marked setup pending until their business onboarding and local records are initialized.
- Employee execution still uses the existing Codex CLI bridge and requires a successful process plus a matching successful routine run record for an execution result of Completed.
- The Apps Script is not deployed by this project. The external Apps Script daily Gmail function and time trigger are not called or changed by the dashboard.
- Daily email reporting in the dashboard remains a local preview draft.
- The C-001 research report, receipt, and employee run history are read only here.

Dashboard task history is stored separately from employee task records. Do not put credentials in source files or browser code.
