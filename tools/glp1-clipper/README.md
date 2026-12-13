# GLP-1 Provider Clipper (private)

A private Chrome/Chromium extension for capturing GLP-1 provider pricing while you browse.
It is not published anywhere; load it unpacked.

## Install
1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** and pick this folder (`tools/glp1-clipper`).
3. Click the toolbar icon to open the side panel, then the ⚙ to enter:
   - **n8n webhook URL** – the production URL of the "GLP-1 Provider Clip Intake" workflow
   - **Token** – the `x-rs-token` value checked by that workflow's first IF node

   Both are stored in the extension's local storage only; nothing secret is in this repo.

## Use
- Open a provider's site, click the icon. Name and URL are pre-filled from the tab.
- Fill in what you can; blanks stay unknown. Cost/month defaults to 3-month price ÷ 3.
- **Send to n8n** saves locally first, then posts to the webhook (n8n writes a JSON file to Drive).
  **Save locally only** skips the send. **Resend unsent** retries anything that failed.
- **JSON / CSV** export everything saved locally (your backup). The JSON uses the same
  field names as the site's provider table.

## Data loss warning
Entries live in `chrome.storage.local`. Removing the extension, or reloading it from a
different folder (which can change its ID), erases them. Export before doing either.

## Requirements
Chrome/Chromium 114+ (side panel API).
