/**
 * YouTube Chat Entry List - Content Script
 */

// 設定と定数
const CONFIG = {
  defaultTrigger: "参加希望",
  storageKeyList: "ycel_list",
  storageKeySettings: "ycel_settings",
  storageKeyVideoId: "ycel_videoId",
  domSelectors: {
    chatContainer: "#items.style-scope.yt-live-chat-item-list-renderer",
    chatItem: "yt-live-chat-text-message-renderer",
    authorName: "#author-name",
    message: "#message",
    authorImg: "#img",
    timestamp: "#timestamp"
  },
  ui: {
    panel: "ycel-panel",
    dragHandle: "ycel-drag-handle",
    body: "ycel-body",
    minimizeBtn: "ycel-minimize-btn",
    closeBtn: "ycel-close-btn",
    triggerInput: "ycel-trigger-input",
    monitorToggle: "ycel-monitor-toggle",
    clearBtn: "ycel-clear-btn",
    tbody: "ycel-tbody",
    deleteBtnClass: "ycel-delete-btn"
  }
};

// 状態管理
let state = {
  triggerWord: CONFIG.defaultTrigger,
  isMonitoring: false,
  entryList: [] // { id, name, icon, displayTimeText }
};

// ============================================================================
// 共通: 初期化処理
// ============================================================================

(async function init() {
  await loadSettings();

  // 役割分担: トップフレームならUIを表示、チャットフレームなら監視を実行
  if (window === window.top) {
    // 自動表示を停止し、メッセージ受信時に表示切り替えを行う
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.action === "TOGGLE_PANEL") {
        const panel = document.getElementById(CONFIG.ui.panel);
        if (panel) {
          panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
        } else {
          initUI();
        }
      }
    });

    // 配信枠が変わった場合(SPA遷移)のチェック
    document.addEventListener('yt-navigate-finish', async () => {
      await loadSettings();
      renderList();
    });
  }
  
  // チャット監視はURL判定または要素判定で行う
  // YouTubeのチャットは通常 /live_chat を含むURLのiframe内にある
  if (location.href.includes("live_chat") || location.hostname === "studio.youtube.com" || document.querySelector(CONFIG.domSelectors.chatContainer)) {
    initChatObserver();
  }
})();

async function loadSettings() {
  const keys = [CONFIG.storageKeySettings];
  if (window === window.top) {
    keys.push(CONFIG.storageKeyList, CONFIG.storageKeyVideoId);
  }
  const data = await chrome.storage.local.get(keys);

  if (window === window.top) {
    const currentVideoId = new URLSearchParams(location.search).get('v');
    if (currentVideoId && data[CONFIG.storageKeyVideoId] !== currentVideoId) {
      state.entryList = [];
      await chrome.storage.local.set({
        [CONFIG.storageKeyList]: [],
        [CONFIG.storageKeyVideoId]: currentVideoId
      });
    } else {
      state.entryList = data[CONFIG.storageKeyList] || [];
    }
  }

  if (data[CONFIG.storageKeySettings]) {
    state.triggerWord = data[CONFIG.storageKeySettings].trigger || CONFIG.defaultTrigger;
    state.isMonitoring = data[CONFIG.storageKeySettings].isActive ?? false;
  }
}

// ============================================================================
// Logic 1: UI Controller (Main Window)
// ============================================================================

function initUI() {
  // 既に存在する場合は作成しない
  if (document.getElementById(CONFIG.ui.panel)) return;

  const panel = document.createElement('div');
  panel.id = CONFIG.ui.panel;
  panel.innerHTML = `
    <div class="ycel-header" id="${CONFIG.ui.dragHandle}">
      <span>Entry List</span>
      <div class="ycel-controls">
        <button id="${CONFIG.ui.minimizeBtn}">_</button>
        <button id="${CONFIG.ui.closeBtn}">×</button>
      </div>
    </div>
    <div class="ycel-body" id="${CONFIG.ui.body}">
      <div class="ycel-settings">
        <input type="text" id="${CONFIG.ui.triggerInput}" value="${state.triggerWord}" placeholder="Trigger Word">
        <div class="ycel-toggle-wrapper">
          <span class="ycel-toggle-label">Monitor</span>
          <label class="ycel-switch">
            <input type="checkbox" id="${CONFIG.ui.monitorToggle}" ${state.isMonitoring ? 'checked' : ''}>
            <span class="ycel-slider"></span>
          </label>
        </div>
        <button id="${CONFIG.ui.clearBtn}">Clear</button>
      </div>
      <div class="ycel-list-container">
        <table id="ycel-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Icon</th>
              <th>User</th>
              <th>Note</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody id="${CONFIG.ui.tbody}"></tbody>
        </table>
      </div>
    </div>
  `;

  document.body.appendChild(panel);

  // イベントリスナー設定
  setupDrag(panel);
  setupUIEvents();
  renderList();

  // ストレージの変更を監視してUIを更新 (Iframeからの追加を検知)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
      if (changes[CONFIG.storageKeyList]) {
        state.entryList = changes[CONFIG.storageKeyList].newValue;
        renderList();
      }
    }
  });
}

function setupUIEvents() {
  // 最小化
  document.getElementById(CONFIG.ui.minimizeBtn).addEventListener('click', () => {
    const body = document.getElementById(CONFIG.ui.body);
    body.style.display = body.style.display === 'none' ? 'block' : 'none';
  });

  // 閉じる (非表示にするだけ)
  document.getElementById(CONFIG.ui.closeBtn).addEventListener('click', () => {
    document.getElementById(CONFIG.ui.panel).style.display = 'none';
  });

  // トリガーワード変更
  document.getElementById(CONFIG.ui.triggerInput).addEventListener('change', (e) => {
    state.triggerWord = e.target.value;
    saveSettings();
  });

  // 監視ON/OFF
  document.getElementById(CONFIG.ui.monitorToggle).addEventListener('change', (e) => {
    state.isMonitoring = e.target.checked;
    saveSettings();
  });

  // クリアボタン
  document.getElementById(CONFIG.ui.clearBtn).addEventListener('click', () => {
    if (confirm('Clear the list?')) {
      state.entryList = [];
      saveList();
      renderList();
    }
  });
}

function renderList() {
  const tbody = document.getElementById(CONFIG.ui.tbody);
  if (!tbody) return;
  
  tbody.innerHTML = '';
  state.entryList.forEach((entry, index) => {
    const timeStr = entry.displayTimeText || "";
    // 備考の取得（後方互換性: remarksがない場合は、nameがoriginalNameと異なればそれを採用）
    const remarks = entry.remarks !== undefined 
      ? entry.remarks 
      : (entry.name && entry.name !== entry.originalName ? entry.name : "");
    const tr = document.createElement('tr');
    if (entry.isDone) {
      tr.style.textDecoration = 'line-through';
      tr.style.opacity = '0.6';
    }
    tr.innerHTML = `
      <td class="ycel-time">${timeStr}</td>
      <td><img src="${entry.icon}" class="ycel-user-icon"></td>
      <td class="ycel-original-name">${entry.originalName}</td>
      <td class="ycel-remarks">${remarks}</td>
      <td><button class="${CONFIG.ui.deleteBtnClass}" data-id="${entry.id}">${entry.isDone ? 'Undo' : 'Done'}</button></td>
    `;
    tbody.appendChild(tr);
  });

  // 削除ボタンのイベント
  document.querySelectorAll(`.${CONFIG.ui.deleteBtnClass}`).forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = e.target.getAttribute('data-id');
      toggleEntryDone(id);
    });
  });
}

function toggleEntryDone(id) {
  const entry = state.entryList.find(e => e.id === id);
  if (entry) {
    entry.isDone = !entry.isDone;
  }
  saveList();
}

function setupDrag(element) {
  const handle = document.getElementById(CONFIG.ui.dragHandle);
  let isDragging = false;
  let offsetX, offsetY;

  handle.addEventListener('mousedown', (e) => {
    isDragging = true;
    offsetX = e.clientX - element.getBoundingClientRect().left;
    offsetY = e.clientY - element.getBoundingClientRect().top;
    element.style.cursor = 'grabbing';
  });

  document.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    element.style.left = `${e.clientX - offsetX}px`;
    element.style.top = `${e.clientY - offsetY}px`;
    element.style.right = 'auto'; // 右寄せ解除
  });

  document.addEventListener('mouseup', () => {
    isDragging = false;
    element.style.cursor = 'default';
  });
}

// ============================================================================
// Logic 2: Chat Watcher (Iframe / DOM Watcher)
// ============================================================================

function initChatObserver() {
  // チャットコンテナが見つかるまで待機 (SPA対策)
  const interval = setInterval(() => {
    const chatContainer = document.querySelector(CONFIG.domSelectors.chatContainer);
    if (chatContainer) {
      clearInterval(interval);
      startObserver(chatContainer);
    }
  }, 1000);
}

function startObserver(targetNode) {
  console.log("[YCEL] Chat Observer Started");
  
  const observer = new MutationObserver((mutations) => {
    // 設定を最新化 (ストレージ経由で同期されていない場合のため)
    chrome.storage.local.get([CONFIG.storageKeySettings], (data) => {
      if (data[CONFIG.storageKeySettings]) {
        state.triggerWord = data[CONFIG.storageKeySettings].trigger;
        state.isMonitoring = data[CONFIG.storageKeySettings].isActive;
      }
      
      if (!state.isMonitoring) return;

      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeName === "YT-LIVE-CHAT-TEXT-MESSAGE-RENDERER") {
            processChatMessage(node);
          }
        });
      });
    });
  });

  observer.observe(targetNode, { childList: true });
}

function processChatMessage(node) {
  const messageEl = node.querySelector(CONFIG.domSelectors.message);
  const authorNameEl = node.querySelector(CONFIG.domSelectors.authorName);
  const imgEl = node.querySelector(CONFIG.domSelectors.authorImg);
  const timestampEl = node.querySelector(CONFIG.domSelectors.timestamp);

  if (!messageEl || !authorNameEl) return;

  // 絵文字(imgタグ)のalt属性も含めてテキスト化する
  let messageText = "";
  messageEl.childNodes.forEach(child => {
    if (child.nodeType === Node.TEXT_NODE) {
      messageText += child.textContent;
    } else if (child.nodeType === Node.ELEMENT_NODE && child.tagName === "IMG") {
      messageText += child.alt || "";
    }
  });
  messageText = messageText.trim();
  const authorName = authorNameEl.textContent.trim();
  const iconUrl = imgEl ? imgEl.src : '';
  
  const displayTimeText = timestampEl ? timestampEl.textContent.trim() : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  
  // トリガー判定
  if (messageText.startsWith(state.triggerWord)) {
    // 備考抽出ロジック
    const contentAfterTrigger = messageText.slice(state.triggerWord.length).trim();

    addEntry({
      id: node.id,
      name: authorName,
      originalName: authorName,
      remarks: contentAfterTrigger,
      icon: iconUrl,
      displayTimeText: displayTimeText
    });
  }
}

function addEntry(newEntry) {
  // 最新のリストを取得してから追加 (競合回避)
  chrome.storage.local.get([CONFIG.storageKeyList], (data) => {
    let currentList = data[CONFIG.storageKeyList] || [];
    
    // 重複チェック
    const exists = currentList.some(e => e.id === newEntry.id);
    if (!exists) {
      currentList.push(newEntry);
      chrome.storage.local.set({ [CONFIG.storageKeyList]: currentList });
    }
  });
}

// ============================================================================
// 共通: ストレージ保存ヘルパー
// ============================================================================

function saveSettings() {
  chrome.storage.local.set({
    [CONFIG.storageKeySettings]: {
      trigger: state.triggerWord,
      isActive: state.isMonitoring
    }
  });
}

function saveList() {
  chrome.storage.local.set({
    [CONFIG.storageKeyList]: state.entryList
  });
}
