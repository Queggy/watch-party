const $ = (id) => document.getElementById(id);
let port = null;
let shown = null;
let lastLogId = 0;
let copied = false;

async function connect() {
  const res = await chrome.runtime.sendMessage({ bg: 'ready' });
  if (!res?.ok) return showProblem('Watch Party couldn’t start. Reload the extension and try again.');
  port = chrome.runtime.connect({ name: 'panel' });
  port.onMessage.addListener((v) => { shown = v; draw(); });
  port.onDisconnect.addListener(() => { port = null; setTimeout(connect, 500); });
}
function showProblem(text) {
  $('startNotice').textContent = text;
  if (shown && shown.phase !== 'idle') $('status').textContent = text;
}
const pretty = (code) => (code ? `${code.slice(0, 4)}-${code.slice(4)}` : '…');

function draw() {
  const v = shown;
  const idle = v.phase === 'idle';
  $('start').hidden = !idle;
  $('room').hidden = idle;
  if (idle) {
    lastLogId = 0;
    $('log').replaceChildren();
    $('startNotice').textContent = v.notice;
    return;
  }
  $('roomCode').textContent = copied ? 'Copied' : pretty(v.code);
  $('page').hidden = !v.page;
  if (v.page) {
    $('page').href = v.page.url;
    $('page').title = v.page.url;
    $('pageTitle').textContent = v.page.title;
    $('pageSite').textContent = new URL(v.page.url).hostname;
  }
  $('members').textContent = v.members.join(', ');
  $('status').textContent = statusText(v);
  const log = $('log');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  for (const entry of v.log) {
    if (entry.id <= lastLogId) continue;
    lastLogId = entry.id;
    const li = document.createElement('li');
    if (entry.note) { li.className = 'note'; li.textContent = entry.note; }
    else {
      const who = document.createElement('strong');
      who.textContent = entry.from + ' ';
      li.append(who, entry.text);
    }
    log.append(li);
  }
  while (log.children.length > 200) log.firstChild.remove();
  if (atBottom) log.scrollTop = log.scrollHeight;
}
function statusText(v) {
  if (v.notice) return v.notice;
  if (v.phase === 'connecting') return 'Connecting…';
  if (!v.video && v.page && !v.host) return 'Open the link above to watch. If the video hasn’t loaded, press play once.';
  if (!v.video) return 'No video found yet. Open the video, and press play once if it hasn’t loaded.';
  if (v.blocked) return 'Click anywhere on the video page to let it play.';
  if (v.waiting.length) return `Waiting for ${v.waiting.join(', ')} to load…`;
  return v.paused ? 'Paused' : 'Playing together';
}

// Sends the command, then attaches the current tab to the party.
async function withTab(command) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !port) return;
  port.postMessage({ ...command, tabId: tab.id });
  const res = await chrome.runtime.sendMessage({ bg: 'watch', tabId: tab.id });
  // Someone joining from an empty tab is fine: the link will bring them to the video.
  if (!res?.ok && command.cmd !== 'join') showProblem('Chrome doesn’t allow this on the current page. Open the video, then choose “Use the video in this tab”.');
}
function saveName() { localStorage.setItem('name', $('name').value.trim()); }

$('name').value = localStorage.getItem('name') || '';
$('create').onclick = () => { saveName(); withTab({ cmd: 'create', name: $('name').value }); };
$('joinForm').onsubmit = (e) => {
  e.preventDefault();
  saveName();
  withTab({ cmd: 'join', name: $('name').value, code: $('code').value });
};
$('useTab').onclick = () => withTab({ cmd: 'tab' });
$('page').onclick = async (e) => {
  e.preventDefault();
  const res = await chrome.runtime.sendMessage({ bg: 'open', url: shown.page.url });
  if (res?.tabId !== undefined) port?.postMessage({ cmd: 'tab', tabId: res.tabId });
};
$('leave').onclick = () => port?.postMessage({ cmd: 'leave' });
$('chatForm').onsubmit = (e) => {
  e.preventDefault();
  port?.postMessage({ cmd: 'chat', text: $('chat').value });
  $('chat').value = '';
};
$('copy').onclick = async () => {
  if (!shown?.code) return;
  await navigator.clipboard.writeText(pretty(shown.code));
  copied = true;
  draw();
  setTimeout(() => { copied = false; if (shown) draw(); }, 1500);
};
connect();
