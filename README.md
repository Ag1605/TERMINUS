# PowerPilot

PowerPilot is a Windows desktop application with a web dashboard for scheduling local power actions and controlling a paired PC remotely.

## Project folders

- `server/` — Express, MongoDB and Socket.IO backend.
- `client/` — React/Vite dashboard.
- `desktop/` — Electron Windows desktop application.

## Requirements

- Node.js 20.19+ (Node.js 22 LTS recommended)
- npm
- MongoDB Atlas or a local MongoDB server
- Windows for desktop power actions

## 1. Configure the backend

Open a terminal in `server/`:

```bash
npm install
```

Create `server/.env` using `.env.example` as the template. Set at least:

- `PORT=5000`
- `MONGODB_URI` to your MongoDB connection string
- `CLIENT_URL` to the dashboard origin (for local development, `http://localhost:5173`)
- `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` to long, random, different secrets
- The cookie/CORS settings documented in `.env.example`

Start the backend:

```bash
npm run dev
```

Check `http://localhost:5000/api/health`.

## 2. Start the dashboard

Open another terminal in `client/`:

```bash
npm install
```

Create `client/.env`:

```env
VITE_API_URL=http://localhost:5000
```

Start the dashboard:

```bash
npm run dev
```

Open `http://localhost:5173`, create an account, and sign in.

## 3. Pair the Windows desktop app

Open another terminal in `desktop/`:

```bash
npm install
npm run dev
```

In the web dashboard:

1. Select **Generate Pairing Code** under **Connect a Windows PC**.
2. Copy the one-time code. It expires after five minutes.
3. In the PowerPilot desktop app, enter the same backend URL and pairing code.
4. Select **Connect Device**.
5. Return to the dashboard and refresh the device list. The PC should appear online once its socket connection is established.

The pairing code can only be used once. The desktop app stores the device credential using Electron `safeStorage`; the raw device token is not displayed in the UI.

For a deployed backend, use its HTTPS URL in both the desktop app and `client/.env` (for example, `VITE_API_URL=https://your-api.example.com`). Remote HTTP URLs are intentionally rejected by the desktop app.

## 4. Remote controls

Keep the desktop app running and connected to the backend. From the dashboard, select the online PC and use:

- Schedule Shutdown
- Schedule Restart
- Cancel Scheduled Action
- Sleep PC
- Hibernate PC

Shutdown and restart durations are entered in minutes (1–10080). Sleep and hibernate act immediately; save your work first.

## Notes

- Never commit `.env` files or share device tokens, database credentials, or JWT secrets.
- If credentials were included in a shared archive or exposed publicly, rotate them.
- The server's connected-device map is in memory. Run a single backend instance unless you add a shared presence layer for multi-instance deployments.
- The desktop power actions are intended for Windows. Sleep/hibernate availability can depend on Windows power settings and hardware.


## QR device pairing

1. Sign in to the PowerPilot web dashboard.
2. Select **Generate Pairing Code**. The dashboard displays both a QR code and the manual 10-character code. The code expires after five minutes and can be used once.
3. Open PowerPilot on the Windows PC and select **Scan Pairing QR Code**.
4. Allow camera access and point the PC camera at the QR code displayed on the dashboard (for example, on your phone or another screen).
5. After the QR is read, confirm by selecting **Connect Device**. Manual code entry remains available as a fallback.

The QR contains only the backend URL and the short-lived pairing code. It does not contain the permanent device token. Camera scanning uses Chromium's built-in `BarcodeDetector`; if camera scanning is unavailable on a system, use the manual pairing code.
