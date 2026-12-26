// Puts player.js into the party's tab, and only that tab.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

const FILES = ['core.js', 'player.js'];
let creating = null;

async function ensureParty() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen.createDocument({
    url: 'party.html',
    reasons: ['WEB_RTC'],
    justification: 'Keeps the party connected while the side panel is closed.',
  }).finally(() => { creating = null; });
  await creating;
}

// Tells the party which page the tab is on.
function sendPage(tab) {
  chrome.runtime.sendMessage({ page: { tabId: tab.id, url: tab.url, title: tab.title } }).catch(() => {});
}

async function watchTab(tabId) {
  await chrome.storage.session.set({ tabId });
  sendPage(await chrome.tabs.get(tabId));
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: FILES });
}

// Opens the shared link in the party's tab, or just shows that tab if it's already there.
async function openPage(url) {
  if (!/^https?:\/\//i.test(url)) return;
  const { tabId } = await chrome.storage.session.get('tabId');
  const tab = tabId === undefined ? null : await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) {
    const created = await chrome.tabs.create({ url });
    await chrome.storage.session.set({ tabId: created.id });
    return { tabId: created.id };
  }
  await chrome.tabs.update(tabId, tab.url === url ? { active: true } : { active: true, url });
  await chrome.windows.update(tab.windowId, { focused: true });
  return { tabId };
}

chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
  if (!change.url && !change.title) return;
  const stored = await chrome.storage.session.get('tabId');
  if (stored.tabId === tabId) sendPage(tab);
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  const jobs = {
    ready: () => ensureParty(),
    watch: () => watchTab(msg.tabId),
    open: () => openPage(String(msg.url)),
    unwatch: () => chrome.storage.session.remove('tabId'),
  };
  if (!Object.hasOwn(jobs, msg.bg)) return;
  jobs[msg.bg]().then((result) => reply({ ok: true, ...result }), (e) => reply({ ok: false, error: String(e?.message || e) }));
  return true;
});

// Covers page changes and players that load later in their own frame.
chrome.webNavigation.onDOMContentLoaded.addListener(async ({ tabId, frameId }) => {
  const stored = await chrome.storage.session.get('tabId');
  if (stored.tabId !== tabId) return;
  chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: FILES }).catch(() => {});
});
