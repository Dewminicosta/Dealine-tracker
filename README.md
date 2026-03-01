# CourseWeb Deadline Tracker — Chrome Extension

Track deadlines and submissions for your SLIIT modules automatically.

## Features

- **Auto-detection**: Visits course pages and extracts deadlines automatically
- **Module Selection**: Choose which modules to track via the ⚙️ settings panel
- **Tick Done**: Check off submitted assignments — they move to the "Done" tab
- **Urgency badges**: Color-coded (🔴 urgent / 🟡 this week / 🟢 on track)
- **Manual add**: Add any deadline manually from the popup
- **Notifications**: System alerts for deadlines due within 2 days
- **Floating button**: On CourseWeb pages, a floating "Deadlines" button lets you view & scan

## Installation

1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer mode** (toggle in the top right)
3. Click **Load unpacked**
4. Select the `deadline-extension` folder
5. Pin the extension to your toolbar

> ⚠️ You'll need an `icon.png` file (any 128×128 PNG). You can rename `icon.svg` to convert it, 
> or use any calendar icon PNG. Place it in the same folder as `manifest.json`.

## Usage

### Auto-tracking
Just visit any module page on `courseweb.sliit.lk` — the extension scans for deadlines and
adds them automatically. A green toast notification appears when deadlines are found.

### Module Selection
1. Click the extension icon
2. Click the ⚙️ gear icon
3. Navigate to a CourseWeb page first (so modules are detected)
4. Tick the modules you care about
5. Click **Save Selection** — only those modules' deadlines will be stored

### Marking Done
Click the checkbox next to any deadline to mark it as submitted.
It moves to the **Done** tab with a strikethrough.

### Manual Deadlines
Click **+ Add** to manually enter any deadline with task name, module, date, and URL.

## Files

```
deadline-extension/
├── manifest.json       # Extension config
├── background.js       # Service worker (alarms, notifications, badge)
├── content.js          # Injected into CourseWeb pages (detection + UI)
├── content.css         # Styles for floating button + panel
├── popup.html          # Extension popup
├── popup.js            # Popup logic
├── popup-style.css     # Popup styles
└── icon.png            # Extension icon (you need to add this)
```
