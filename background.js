// Background service worker for deadline reminders

chrome.runtime.onInstalled.addListener(() => {
  // Set up daily alarm for deadline checks
  chrome.alarms.create('dailyCheck', {
    periodInMinutes: 60
  });
  console.log('CourseWeb Deadline Tracker installed');
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'dailyCheck') {
    checkUpcomingDeadlines();
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'checkDeadlines') {
    checkUpcomingDeadlines().then(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.action === 'deadlinesExtracted') {
    const count = message.count || 0;
    if (count > 0) {
      chrome.action.setBadgeText({ text: String(count) });
      chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
    }
    sendResponse({ ok: true });
    return true;
  }

  if (message.action === 'showExtractionNotice') {
    chrome.tabs.sendMessage(sender.tab.id, { action: 'triggerExtraction' }, (resp) => {
      if (chrome.runtime.lastError) {
        console.warn('Content script not ready:', chrome.runtime.lastError.message);
      }
    });
    sendResponse({ ok: true });
    return true;
  }
});

async function checkUpcomingDeadlines() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['deadlines', 'selectedModules'], (result) => {
      const deadlines = result.deadlines || [];
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const urgent = deadlines.filter(dl => {
        if (dl.done) return false;
        const deadline = new Date(dl.date);
        deadline.setHours(0, 0, 0, 0);
        const diff = Math.ceil((deadline - today) / (1000 * 60 * 60 * 24));
        return diff >= 0 && diff <= 2;
      });

      if (urgent.length > 0) {
        chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icon.png',
          title: `⚠️ ${urgent.length} Urgent Deadline${urgent.length > 1 ? 's' : ''}!`,
          message: urgent.map(d => `• ${d.task} — due ${formatDateShort(d.date)}`).join('\n'),
          priority: 2
        });
      }

      // Update badge
      const pending = deadlines.filter(dl => {
        if (dl.done) return false;
        const deadline = new Date(dl.date);
        return deadline >= today;
      });

      if (pending.length > 0) {
        chrome.action.setBadgeText({ text: String(pending.length) });
        chrome.action.setBadgeBackgroundColor({ color: pending.length <= 2 ? '#ef4444' : '#f59e0b' });
      } else {
        chrome.action.setBadgeText({ text: '' });
      }

      resolve();
    });
  });
}

function formatDateShort(dateStr) {
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url?.includes('courseweb.sliit.lk')) {
    if (chrome.scripting && chrome.scripting.executeScript) {
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        func: () => {
          if (typeof window.__deadlineTrackerInit === 'function') {
            window.__deadlineTrackerInit();
          }
        }
      }).catch(err => console.log('scripting note:', err.message));
    }
  }
});
