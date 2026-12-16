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

- The eight source kits and their routine instruction files are included under `employees/<slug>`. The dashboard uses these files to route and prepare on-demand tasks through the configured Groq model.
- The separate personal employee workspaces are not installed on the Render service. Those workspaces require an AI agent session on the member's own machine, business onboarding, local state files, and any schedules the member chooses to register.
- The AI Employees' declared capability connections are configuration only until the member connects and verifies the relevant provider accounts.
- The dashboard's on-demand task history is stored separately from employee run logs and is synced to Google Sheets when the integration is connected.
- The Apps Script source is included in this repository, but its deployment and Script Properties are managed separately.
- The external Apps Script daily Gmail function and time trigger are not called or changed by the dashboard. The dashboard's daily email view is a preview, not proof of an automated email delivery.

Do not put credentials in source files or browser code.
