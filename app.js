const textArea = document.getElementById("sharedText");
const statusEl = document.getElementById("status");
const roomInput = document.getElementById("roomInput");
const titleInput = document.getElementById("titleInput");
const linkInput = document.getElementById("linkInput");
const categoryInput = document.getElementById("categoryInput");
const priorityInput = document.getElementById("priorityInput");
const dueDateInput = document.getElementById("dueDateInput");
const tagsInput = document.getElementById("tagsInput");
const noteInput = document.getElementById("noteInput");
const codeInput = document.getElementById("codeInput");
const fileInput = document.getElementById("fileInput");
const dropZone = document.getElementById("dropZone");
const uploadProgressBar = document.getElementById("uploadProgressBar");
const uploadProgressText = document.getElementById("uploadProgressText");
const fileTransferStatusEl = document.getElementById("fileTransferStatus");
const attachmentList = document.getElementById("attachmentList");
const roomErrorEl = document.getElementById("roomError");
const uploadErrorEl = document.getElementById("uploadError");
const recentRoomsListEl = document.getElementById("recentRoomsList");
const joinBtn = document.getElementById("joinBtn");
const generateBtn = document.getElementById("generateBtn");
const copyRoomBtn = document.getElementById("copyRoomBtn");
const copyBtn = document.getElementById("copyBtn");
const clearBtn = document.getElementById("clearBtn");
const sendUpdateBtn = document.getElementById("sendUpdateBtn");
const roomNameInput = document.getElementById("roomNameInput");
const saveRoomNameBtn = document.getElementById("saveRoomNameBtn");
const statsEl = document.getElementById("stats");
const roomInfoEl = document.getElementById("roomInfo");
const lastUpdateEl = document.getElementById("lastUpdate");
const memberListEl = document.getElementById("memberList");
const currentRoomBadgeEl = document.getElementById("currentRoomBadge");
const currentRoomNameBadgeEl = document.getElementById("currentRoomNameBadge");
const memberSummaryEl = document.getElementById("memberSummary");
const matchHintEl = document.getElementById("matchHint");
const connectionBadgeEl = document.getElementById("connectionBadge");
const connectionBadgeTextEl = document.getElementById("connectionBadgeText");
const syncBadgeEl = document.getElementById("syncBadge");
const syncBadgeTextEl = document.getElementById("syncBadgeText");
const copyLinkBtn = document.getElementById("copyLinkBtn");
const browseFilesBtn = document.getElementById("browseFilesBtn");
const fileCountBadgeEl = document.getElementById("fileCountBadge");
const toastContainerEl = document.getElementById("toastContainer");

const API_ENDPOINT = "api.php";
const CLIENT_ID_KEY = "sync_client_id_v1";
const RECENT_ROOMS_KEY = "sync_recent_joined_rooms_v1";
const ROOM_CACHE_KEY = "sync_room_cache_v1";
const LAST_ROOM_KEY = "sync_last_room_v1";
const ROOM_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_ATTACHMENTS = 12;
const MAX_ATTACHMENT_BYTES = 30 * 1024 * 1024;
const ROOM_NAME_MAX_LENGTH = 60;
const POLL_INTERVAL_MS = 1200;
const POLL_INTERVAL_HIDDEN_MS = 3000;
const AUTO_SEND_INTERVAL_MS = 1200;
const API_RETRY_COUNT = 2;
const API_RETRY_DELAY_MS = 800;
const ATTACHMENT_RETRY_COUNT = 3;
const OFFLINE_FAILURE_THRESHOLD = 5;

let applyingRemoteUpdate = false;
let currentRoom = "";
let onlineCount = 0;
let sharedAttachments = [];
let members = [];
let attachmentObjectUrls = [];
let recentJoinedRooms = [];
let roomCache = {};
let statusResetTimer = null;
let currentRoomName = "";
let connectionReady = false;
let pollTimer = null;
let pollInFlight = false;
let reconnectTimer = null;
let hasPendingChanges = false;
let pendingAutoJoinRoom = "";
let autoSendTimer = null;
let pendingChangedAt = 0;
let sendingInProgress = false;
let shouldAutoRejoin = false;
let userEditingRoomInput = false;
let userEditingRoomName = false;
let consecutiveApiFailures = 0;
let lastSuccessfulSyncAt = 0;
let documentVisible = true;

function showToast(message, type = "info", durationMs = 3200) {
  if (!toastContainerEl || !message) {
    return;
  }

  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  toastContainerEl.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, durationMs);
}

function updateConnectionBadge() {
  if (!connectionBadgeEl || !connectionBadgeTextEl) {
    return;
  }

  connectionBadgeEl.classList.remove("badge-online", "badge-offline");
  if (connectionReady) {
    connectionBadgeEl.classList.add("badge-online");
    connectionBadgeTextEl.textContent = currentRoom ? `Online · Room ${currentRoom}` : "Online";
  } else {
    connectionBadgeEl.classList.add("badge-offline");
    connectionBadgeTextEl.textContent = "Offline";
  }
}

function updateSyncBadge(state = "idle") {
  if (!syncBadgeEl || !syncBadgeTextEl) {
    return;
  }

  syncBadgeEl.classList.remove("badge-sync-idle", "badge-sync-pending", "badge-sync-syncing", "badge-sync-synced");
  const map = {
    idle: ["badge-sync-idle", "Idle"],
    pending: ["badge-sync-pending", "Unsaved"],
    syncing: ["badge-sync-syncing", "Syncing..."],
    synced: ["badge-sync-synced", "Synced"],
  };
  const [cls, text] = map[state] || map.idle;
  syncBadgeEl.classList.add(cls);
  syncBadgeTextEl.textContent = text;
}

function setStatus(message, type = "info", autoResetMs = 0) {
  statusEl.textContent = message || "";
  statusEl.classList.remove("connected", "status-error", "status-info");

  if (type === "success") {
    statusEl.classList.add("connected");
  } else if (type === "error") {
    statusEl.classList.add("status-error");
  } else {
    statusEl.classList.add("status-info");
  }

  if (type === "error" || type === "success") {
    showToast(message, type);
  }

  updateConnectionBadge();

  if (statusResetTimer) {
    clearTimeout(statusResetTimer);
    statusResetTimer = null;
  }

  if (autoResetMs > 0) {
    statusResetTimer = setTimeout(() => {
      if (isConnected()) {
        setStatus(currentRoom ? `Connected · Room ${currentRoom}` : "Connected", "success");
      }
    }, autoResetMs);
  }
}

function isConnected() {
  return connectionReady;
}

function updateActionAvailability() {
  const normalizedInput = normalizeRoom(roomInput.value);
  const hasRoomInput = Boolean(currentRoom || normalizedInput);
  const connected = isConnected();

  joinBtn.disabled = !connected || !normalizedInput;
  generateBtn.disabled = !connected;
  copyRoomBtn.disabled = !hasRoomInput;
  copyBtn.disabled = !hasRoomInput;
  clearBtn.disabled = !hasRoomInput;
  saveRoomNameBtn.disabled = !connected || !currentRoom;
  if (copyLinkBtn) {
    copyLinkBtn.disabled = !hasRoomInput;
  }
  if (sendUpdateBtn) {
    sendUpdateBtn.disabled = !connected || !currentRoom || !hasPendingChanges;
  }
  updateSyncBadge(
    sendingInProgress ? "syncing" : hasPendingChanges ? "pending" : lastSuccessfulSyncAt ? "synced" : "idle"
  );
}

function markPendingChanges(message = "") {
  if (applyingRemoteUpdate) {
    return;
  }

  const wasPending = hasPendingChanges;
  hasPendingChanges = true;
  pendingChangedAt = Date.now();

  const cacheRoom = currentRoom || normalizeRoom(roomInput.value);
  if (cacheRoom) {
    cacheRoomShared(cacheRoom, getSharedPayload(true));
  }

  if (!wasPending && message) {
    setStatus(message, "info", 1800);
  }

  updateSyncBadge("pending");
  ensureAutoSendTimer();
  updateActionAvailability();
}

function clearPendingChanges() {
  hasPendingChanges = false;
  pendingChangedAt = 0;
  if (autoSendTimer) {
    clearInterval(autoSendTimer);
    autoSendTimer = null;
  }
  lastSuccessfulSyncAt = Date.now();
  updateActionAvailability();
}

function ensureAutoSendTimer() {
  if (autoSendTimer) {
    return;
  }

  autoSendTimer = setInterval(() => {
    void maybeAutoSendPending();
  }, AUTO_SEND_INTERVAL_MS);
}

async function maybeAutoSendPending() {
  if (!hasPendingChanges || !currentRoom || !connectionReady || sendingInProgress) {
    return;
  }

  const idleForMs = Date.now() - pendingChangedAt;
  if (idleForMs < 600) {
    return;
  }

  sendingInProgress = true;
  updateSyncBadge("syncing");
  try {
    const sent = await sendSharedUpdate(false, { silent: true });
    if (sent) {
      await pollCurrentRoom();
    }
  } finally {
    sendingInProgress = false;
    updateActionAvailability();
  }
}

function showRoomError(message) {
  roomErrorEl.textContent = message || "";
}

function showUploadError(message) {
  uploadErrorEl.textContent = message || "";
}

function setTransferStatus(message) {
  if (!fileTransferStatusEl) {
    return;
  }

  fileTransferStatusEl.textContent = message ? message.replace("File transfer status: ", "Transfer: ") : "Transfer: idle";
}

function getInviteLink(roomCode) {
  const url = new URL(window.location.href);
  url.searchParams.set("room", roomCode);
  return url.toString();
}

function safeParseMessage(raw) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

let attachmentFetchInFlight = new Set();

async function apiRequest(action, payload = {}, method = "POST", retries = API_RETRY_COUNT, options = {}) {
  const softFail = Boolean(options.softFail);
  const reqOptions = {
    method,
    headers: {
      "Content-Type": "application/json",
    },
    cache: "no-store",
  };

  if (method !== "GET") {
    reqOptions.body = JSON.stringify(payload);
  }

  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(`${API_ENDPOINT}?action=${encodeURIComponent(action)}`, reqOptions);
      const rawText = await response.text();
      const data = safeParseMessage(rawText);

      if (!response.ok || !data || data.ok === false) {
        const errMsg = (data && data.error) || (rawText ? rawText.slice(0, 120) : `Request failed: ${action}`);
        throw new Error(errMsg);
      }

      consecutiveApiFailures = 0;
      connectionReady = true;
      updateConnectionBadge();
      updateActionAvailability();
      return data;
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(API_RETRY_DELAY_MS * (attempt + 1));
      }
    }
  }

  if (!softFail) {
    consecutiveApiFailures += 1;
    if (consecutiveApiFailures >= OFFLINE_FAILURE_THRESHOLD) {
      if (connectionReady && currentRoom) {
        shouldAutoRejoin = true;
      }
      connectionReady = false;
      updateConnectionBadge();
      updateActionAvailability();
      scheduleReconnect(1600);
    }
  }

  throw lastError || new Error(`Request failed: ${action}`);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function applyRoomState(message) {
  if (!message || typeof message !== "object") {
    return;
  }

  const incomingRoom = normalizeRoom(message.room || "");
  const typedRoom = normalizeRoom(roomInput.value);
  if (!currentRoom && !typedRoom && incomingRoom) {
    return;
  }

  currentRoom = normalizeRoom(message.room || currentRoom);
  if (!userEditingRoomInput) {
    roomInput.value = currentRoom;
  }
  currentRoomName = normalizeRoomName(currentRoom, message.roomName || currentRoomName || "");
  if (!userEditingRoomName) {
    roomNameInput.value = currentRoomName;
  }
  cacheRoomName(currentRoom, currentRoomName);
  onlineCount = Number(message.online) || 0;
  members = Array.isArray(message.members) ? message.members : [];

  if (message.shared && typeof message.shared === "object") {
    syncRemoteAttachments(message.shared.attachments);
    if (hasPendingChanges) {
      void maybeAutoSendPending();
    } else {
      setSharedFromMessage(message.shared, true, "remote");
    }
  }

  touchRoomActivity(currentRoom);
  saveLastRoom(currentRoom);
  setLastUpdate(message.lastUpdatedAt, message.lastUpdatedBy);
  renderRoomInfo();
  renderMembers();
}

async function pollCurrentRoom() {
  if (!currentRoom || pollInFlight) {
    return;
  }

  pollInFlight = true;

  try {
    const payload = await apiRequest("poll", { room: currentRoom, clientId }, "POST", 1, { softFail: true });
    applyRoomState(payload);
    consecutiveApiFailures = 0;
    connectionReady = true;
    updateConnectionBadge();
  } catch (error) {
    if (currentRoom) {
      setStatus("Sync slow — retrying...", "info", 1800);
    }
  } finally {
    pollInFlight = false;
  }
}

function scheduleReconnect(delayMs = 1600) {
  if (reconnectTimer) {
    return;
  }

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;

    try {
      await apiRequest("ping", {}, "GET");

      if (shouldAutoRejoin && currentRoom) {
        const payload = await apiRequest("join", { room: currentRoom, clientId });
        applyRoomState(payload);
        startPolling();
        shouldAutoRejoin = false;
        setStatus("Reconnected", "success", 1800);
      } else {
        if (!currentRoom) {
          shouldAutoRejoin = false;
        }
        setStatus(currentRoom ? `Connected · Room ${currentRoom}` : "Connected", "success", 1500);
      }
    } catch (error) {
      setStatus("Sync issue. Retrying...", "error", 2200);
      scheduleReconnect(2500);
    }
  }, delayMs);
}

function startPolling() {
  stopPolling();

  if (!currentRoom) {
    return;
  }

  void pollCurrentRoom();

  const interval = documentVisible ? POLL_INTERVAL_MS : POLL_INTERVAL_HIDDEN_MS;
  pollTimer = setInterval(() => {
    void pollCurrentRoom();
  }, interval);
}

function restartPollingWithInterval() {
  if (currentRoom && pollTimer) {
    startPolling();
  }
}

function loadRoomCache() {
  try {
    const raw = localStorage.getItem(ROOM_CACHE_KEY);
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    return parsed;
  } catch (error) {
    return {};
  }
}

function saveRoomCache() {
  try {
    localStorage.setItem(ROOM_CACHE_KEY, JSON.stringify(roomCache));
  } catch (error) {
    // Ignore browser storage errors.
  }
}

function pruneExpiredRoomCache() {
  const now = Date.now();
  let changed = false;

  Object.keys(roomCache).forEach((roomCode) => {
    const entry = roomCache[roomCode];
    const lastActivityAt = Number(entry && entry.lastActivityAt);

    if (!lastActivityAt || now - lastActivityAt > ROOM_CACHE_TTL_MS) {
      delete roomCache[roomCode];
      changed = true;
    }
  });

  if (changed) {
    saveRoomCache();
  }
}

function touchRoomActivity(roomCode) {
  const normalized = normalizeRoom(roomCode);
  if (!normalized) {
    return;
  }

  const existing = roomCache[normalized] || {};
  roomCache[normalized] = {
    ...existing,
    lastActivityAt: Date.now(),
  };
  saveRoomCache();
}

function saveLastRoom(roomCode) {
  const normalized = normalizeRoom(roomCode);

  try {
    if (!normalized) {
      localStorage.removeItem(LAST_ROOM_KEY);
      return;
    }
    localStorage.setItem(LAST_ROOM_KEY, normalized);
  } catch (error) {
    // Ignore browser storage errors.
  }
}

function getLastRoom() {
  try {
    return normalizeRoom(localStorage.getItem(LAST_ROOM_KEY) || "");
  } catch (error) {
    return "";
  }
}

function cacheRoomShared(roomCode, shared) {
  const normalized = normalizeRoom(roomCode);
  if (!normalized || !shared || typeof shared !== "object") {
    return;
  }

  roomCache[normalized] = {
    shared,
    lastActivityAt: Date.now(),
  };
  saveRoomCache();
}

function normalizeRoomName(roomCode, value) {
  const fallback = `Room ${roomCode}`;
  const normalized = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, ROOM_NAME_MAX_LENGTH);

  return normalized || fallback;
}

function cacheRoomName(roomCode, roomName) {
  const normalizedRoom = normalizeRoom(roomCode);
  if (!normalizedRoom) {
    return;
  }

  const existing = roomCache[normalizedRoom] || {};
  roomCache[normalizedRoom] = {
    ...existing,
    roomName: normalizeRoomName(normalizedRoom, roomName),
    lastActivityAt: Date.now(),
  };
  saveRoomCache();
}

function getCachedRoomName(roomCode) {
  const normalizedRoom = normalizeRoom(roomCode);
  if (!normalizedRoom) {
    return "";
  }

  const entry = roomCache[normalizedRoom];
  if (!entry || typeof entry.roomName !== "string") {
    return "";
  }

  return normalizeRoomName(normalizedRoom, entry.roomName);
}

function getCachedRoomShared(roomCode) {
  const normalized = normalizeRoom(roomCode);
  if (!normalized) {
    return null;
  }

  const entry = roomCache[normalized];
  if (!entry || !entry.shared || typeof entry.shared !== "object") {
    return null;
  }

  return entry.shared;
}

function removeRoomCache(roomCode) {
  const normalized = normalizeRoom(roomCode);
  if (!normalized || !roomCache[normalized]) {
    return;
  }

  delete roomCache[normalized];
  saveRoomCache();
}

function getOrCreateClientId() {
  const existing = localStorage.getItem(CLIENT_ID_KEY);
  if (existing) {
    return existing;
  }

  const newId = `client_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
  localStorage.setItem(CLIENT_ID_KEY, newId);
  return newId;
}

const clientId = getOrCreateClientId();

function normalizeRoom(value) {
  return (value || "").trim().toLowerCase().replace(/[^a-z0-9-_]/g, "");
}

function formatBytes(bytes) {
  if (!bytes) {
    return "0 B";
  }

  if (bytes < 1024) {
    return `${bytes} B`;
  }

  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function clearAttachmentObjectUrls() {
  attachmentObjectUrls.forEach((url) => {
    URL.revokeObjectURL(url);
  });
  attachmentObjectUrls = [];
}

function getObjectUrlFromDataUrl(item) {
  if (!item || typeof item.dataUrl !== "string") {
    return null;
  }

  const commaIndex = item.dataUrl.indexOf(",");
  if (commaIndex < 0) {
    return null;
  }

  const base64 = item.dataUrl.slice(commaIndex + 1);
  if (!base64) {
    return null;
  }

  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    const blob = new Blob([bytes], { type: item.mimeType || "application/octet-stream" });
    const objectUrl = URL.createObjectURL(blob);
    attachmentObjectUrls.push(objectUrl);
    return objectUrl;
  } catch (error) {
    return null;
  }
}

function loadRecentRooms() {
  try {
    const raw = localStorage.getItem(RECENT_ROOMS_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((room) => typeof room === "string" && room.trim()).slice(0, 8);
  } catch (error) {
    return [];
  }
}

function saveRecentRooms() {
  try {
    localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(recentJoinedRooms));
  } catch (error) {
    // Ignore browser storage errors.
  }
}

function renderRecentRooms() {
  recentRoomsListEl.innerHTML = "";

  if (!recentJoinedRooms.length) {
    const empty = document.createElement("span");
    empty.className = "field-help";
    empty.textContent = "No recent rooms yet";
    recentRoomsListEl.appendChild(empty);
    return;
  }

  recentJoinedRooms.forEach((roomCode) => {
    const item = document.createElement("div");
    item.className = "recent-room-item";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "recent-room-btn";
    const cachedName = getCachedRoomName(roomCode);
    const displayName = cachedName && cachedName !== `Room ${roomCode}` ? `${roomCode} · ${cachedName}` : roomCode;
    btn.textContent = displayName;
    btn.title = `Join room ${roomCode}`;
    btn.addEventListener("click", () => {
      roomInput.value = roomCode;
      joinCurrentRoom("manual");
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "recent-room-remove";
    removeBtn.textContent = "x";
    removeBtn.title = "Remove from list";
    removeBtn.addEventListener("click", () => {
      removeRecentRoom(roomCode);
    });

    item.append(btn, removeBtn);
    recentRoomsListEl.appendChild(item);
  });
}

function addRecentRoom(roomCode) {
  const normalized = normalizeRoom(roomCode);
  if (!normalized) {
    return;
  }

  recentJoinedRooms = [normalized, ...recentJoinedRooms.filter((room) => room !== normalized)].slice(0, 8);
  saveRecentRooms();
  renderRecentRooms();
}

function removeRecentRoom(roomCode) {
  recentJoinedRooms = recentJoinedRooms.filter((room) => room !== roomCode);
  saveRecentRooms();
  renderRecentRooms();
}

function getSharedPayload(includeAttachments = false) {
  const payload = {
    title: titleInput.value,
    link: linkInput.value,
    category: categoryInput.value,
    priority: priorityInput.value,
    dueDate: dueDateInput.value,
    tags: tagsInput.value,
    note: noteInput.value,
    text: textArea.value,
    code: codeInput.value,
  };

  if (includeAttachments) {
    payload.attachments = sharedAttachments;
  }

  return payload;
}

function renderAttachmentList() {
  clearAttachmentObjectUrls();
  attachmentList.innerHTML = "";

  if (sharedAttachments.length === 0) {
    const empty = document.createElement("p");
    empty.className = "attachment-empty";
    empty.textContent = "No files shared yet — upload above";
    attachmentList.appendChild(empty);
    if (fileCountBadgeEl) {
      fileCountBadgeEl.textContent = "0 files";
    }
    return;
  }

  if (fileCountBadgeEl) {
    fileCountBadgeEl.textContent = `${sharedAttachments.length} file${sharedAttachments.length === 1 ? "" : "s"}`;
  }

  sharedAttachments.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "attachment-item" + (item.uploading ? " is-uploading" : "");

    const info = document.createElement("div");
    info.className = "attachment-info";
    info.textContent = `${item.name} (${formatBytes(item.size)})`;

    const ownerBadge = document.createElement("span");
    ownerBadge.className = "attachment-owner";
    if (item.uploading) {
      ownerBadge.classList.add("owner-uploading");
      ownerBadge.textContent = "Uploading...";
    } else if (item.downloading) {
      ownerBadge.classList.add("owner-uploading");
      ownerBadge.textContent = "Downloading...";
    } else if (item.ownerId === clientId) {
      ownerBadge.classList.add("owner-you");
      ownerBadge.textContent = item.pending ? "Ready" : "Yours";
    } else {
      ownerBadge.classList.add("owner-received");
      ownerBadge.textContent = "Received";
    }
    info.appendChild(ownerBadge);

    const actions = document.createElement("div");
    actions.className = "attachment-actions";

    const fileUrl = getObjectUrlFromDataUrl(item) || item.dataUrl || "#";

    const openLink = document.createElement("a");
    openLink.href = fileUrl;
    openLink.target = "_blank";
    openLink.rel = "noreferrer";
    openLink.textContent = item.downloading ? "Loading..." : "View";
    if (!item.dataUrl || item.downloading) {
      openLink.style.pointerEvents = "none";
      openLink.style.opacity = "0.5";
    }

    const downloadLink = document.createElement("a");
    downloadLink.href = fileUrl;
    downloadLink.download = item.name || "shared-file";
    downloadLink.textContent = "Download";
    if (!item.dataUrl || item.downloading) {
      downloadLink.style.pointerEvents = "none";
      downloadLink.style.opacity = "0.5";
    }

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-mini btn-danger";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", async () => {
      if (item.ownerId !== clientId) {
        setStatus("Only the uploader can delete this file", "error", 2200);
        return;
      }

      if (item.pending) {
        sharedAttachments = sharedAttachments.filter((_, i) => i !== index);
        renderAttachmentList();
        updateStats();
        markPendingChanges("Pending file removed. Click Send to sync.");
        return;
      }

      const removed = await sendAttachmentRemove(item.id);
      if (!removed) {
        return;
      }

      sharedAttachments = sharedAttachments.filter((_, i) => i !== index);
      renderAttachmentList();
      setStatus("File removed", "success", 2000);
    });

    if (item.ownerId === clientId) {
      actions.append(openLink, downloadLink, removeBtn);
    } else {
      actions.append(openLink, downloadLink);
    }
    row.append(info, actions);

    if (item.mimeType && item.mimeType.startsWith("image/") && item.dataUrl) {
      const img = document.createElement("img");
      img.src = item.dataUrl;
      img.alt = item.name;
      img.className = "attachment-preview";
      row.appendChild(img);
    }

    if (item.mimeType && item.mimeType.startsWith("video/") && item.dataUrl) {
      const video = document.createElement("video");
      video.src = item.dataUrl;
      video.controls = true;
      video.className = "attachment-preview";
      row.appendChild(video);
    }

    attachmentList.appendChild(row);
  });
}

function mergeAttachmentLists(incoming, existing) {
  const existingMap = new Map(existing.map((item) => [item.id, item]));

  return incoming.map((item) => {
    const local = existingMap.get(item.id);
    if (local && local.dataUrl) {
      return { ...item, dataUrl: local.dataUrl, pending: false, uploading: false };
    }
    return { ...item, dataUrl: item.dataUrl || "", pending: false, uploading: false };
  });
}

async function fetchAttachmentContent(attachmentId) {
  if (!currentRoom || !attachmentId || attachmentFetchInFlight.has(attachmentId)) {
    return null;
  }

  attachmentFetchInFlight.add(attachmentId);
  try {
    const response = await apiRequest(
      "attachment_get",
      { room: currentRoom, clientId, attachmentId },
      "POST",
      2,
      { softFail: true }
    );
    return response.attachment || null;
  } catch (error) {
    return null;
  } finally {
    attachmentFetchInFlight.delete(attachmentId);
  }
}

async function downloadMissingAttachments() {
  if (!currentRoom) {
    return;
  }

  const missing = sharedAttachments.filter(
    (item) => item.id && !item.dataUrl && !item.uploading && item.ready !== false
  );

  if (!missing.length) {
    return;
  }

  let downloaded = 0;
  for (const item of missing) {
    const index = sharedAttachments.findIndex((entry) => entry.id === item.id);
    if (index < 0) {
      continue;
    }

    sharedAttachments[index] = { ...sharedAttachments[index], downloading: true };
    renderAttachmentList();

    const full = await fetchAttachmentContent(item.id);
    if (full && full.dataUrl) {
      sharedAttachments[index] = { ...full, pending: false, downloading: false };
      downloaded += 1;
    } else {
      sharedAttachments[index] = { ...sharedAttachments[index], downloading: false };
    }
  }

  if (downloaded > 0) {
    renderAttachmentList();
    updateStats();
    setTransferStatus(`Transfer: received ${downloaded} file(s)`);
    showToast(`Downloaded ${downloaded} file(s)`, "success");
  }
}

function syncRemoteAttachments(incomingAttachments) {
  if (!Array.isArray(incomingAttachments)) {
    return false;
  }

  const pendingLocal = sharedAttachments.filter((item) => item.pending || item.uploading);
  const pendingIds = new Set(pendingLocal.map((item) => item.id));
  const remoteItems = incomingAttachments
    .filter((item) => !pendingIds.has(item.id))
    .map((item) => ({ ...item, pending: false, uploading: false }));
  const remoteIds = new Set(remoteItems.map((item) => item.id));
  const keptPending = pendingLocal.filter((item) => !remoteIds.has(item.id));
  const merged = mergeAttachmentLists([...remoteItems, ...keptPending], sharedAttachments);

  const previousIds = sharedAttachments.map((item) => item.id).join("|");
  const nextIds = merged.map((item) => item.id).join("|");
  if (previousIds === nextIds) {
    void downloadMissingAttachments();
    return false;
  }

  sharedAttachments = merged;
  renderAttachmentList();
  updateStats();
  void downloadMissingAttachments();
  return true;
}

function setSharedFromMessage(shared, persist = true, source = "remote") {
  const previousAttachmentIds = new Set(sharedAttachments.map((item) => item.id));
  const incomingAttachments = Array.isArray(shared.attachments) ? shared.attachments.slice(0, MAX_ATTACHMENTS) : [];

  applyingRemoteUpdate = true;
  titleInput.value = typeof shared.title === "string" ? shared.title : "";
  linkInput.value = typeof shared.link === "string" ? shared.link : "";
  categoryInput.value = typeof shared.category === "string" ? shared.category : "general";
  priorityInput.value = typeof shared.priority === "string" ? shared.priority : "normal";
  dueDateInput.value = typeof shared.dueDate === "string" ? shared.dueDate : "";
  tagsInput.value = typeof shared.tags === "string" ? shared.tags : "";
  noteInput.value = typeof shared.note === "string" ? shared.note : "";
  textArea.value = typeof shared.text === "string" ? shared.text : "";
  codeInput.value = typeof shared.code === "string" ? shared.code : "";
  sharedAttachments = mergeAttachmentLists(incomingAttachments, sharedAttachments);
  applyingRemoteUpdate = false;
  clearPendingChanges();

  renderAttachmentList();
  updateStats();
  void downloadMissingAttachments();

  if (persist && currentRoom) {
    cacheRoomShared(currentRoom, getSharedPayload(true));
  }

  if (source === "remote") {
    const newFromOthers = incomingAttachments.filter(
      (item) => !previousAttachmentIds.has(item.id) && item.ownerId && item.ownerId !== clientId
    );
    const deliveredMine = incomingAttachments.filter(
      (item) => !previousAttachmentIds.has(item.id) && item.ownerId === clientId
    );

    if (newFromOthers.length > 0) {
      const count = newFromOthers.length;
      setTransferStatus(`File transfer status: received ${count} file(s)`);
      setStatus(`Received ${count} new file(s)`, "info", 2500);
    } else if (deliveredMine.length > 0) {
      setTransferStatus("File transfer status: upload delivered to room");
    }
  }
}

function updateStats() {
  const allText = [
    titleInput.value,
    linkInput.value,
    categoryInput.value,
    priorityInput.value,
    dueDateInput.value,
    tagsInput.value,
    noteInput.value,
    textArea.value,
    codeInput.value,
  ].join("\n");

  const attachmentBytes = sharedAttachments.reduce((acc, item) => acc + (item.size || 0), 0);
  const characters = allText.length;
  const words = allText.trim() ? allText.trim().split(/\s+/).length : 0;
  const lines = allText.length ? allText.split(/\r?\n/).length : 1;

  statsEl.textContent = `Characters: ${characters} · Words: ${words} · Lines: ${lines} · Files: ${sharedAttachments.length} (${formatBytes(attachmentBytes)})`;
}

function renderRoomInfo() {
  const visibleOnline = currentRoom && connectionReady ? Math.max(onlineCount, members.length, 1) : onlineCount;
  roomInfoEl.textContent = `Room: ${currentRoom || "-"} | Online: ${visibleOnline}`;

  if (currentRoomBadgeEl) {
    const selectedRoom = normalizeRoom(roomInput.value);
    currentRoomBadgeEl.textContent = currentRoom || (selectedRoom ? `${selectedRoom} (not joined)` : "-");
  }

  if (currentRoomNameBadgeEl) {
    const selectedRoom = normalizeRoom(roomInput.value);
    const visibleRoom = currentRoom || selectedRoom;
    if (!visibleRoom) {
      currentRoomNameBadgeEl.textContent = "-";
    } else {
      const name = currentRoomName || getCachedRoomName(visibleRoom) || normalizeRoomName(visibleRoom, "");
      currentRoomNameBadgeEl.textContent = name;
    }
  }

  if (memberSummaryEl) {
    if (!currentRoom) {
      memberSummaryEl.textContent = "—";
    } else {
      const visibleOnline = Math.max(members.length, onlineCount, 1);
      memberSummaryEl.textContent = String(visibleOnline);
    }
  }

  updateActionAvailability();
}

function renderMembers() {
  memberListEl.innerHTML = "";

  if (!members.length) {
    const li = document.createElement("li");
    li.textContent = currentRoom ? "Only you (for now)" : "No members";
    memberListEl.appendChild(li);
    return;
  }

  members.forEach((member) => {
    const li = document.createElement("li");
    const isCurrentUser = member && member.id === clientId;
    const name = member.label || member.id || "Member";
    li.textContent = isCurrentUser ? `${name} (You)` : name;
    if (isCurrentUser) {
      li.classList.add("is-you");
    }
    memberListEl.appendChild(li);
  });
}

function setLastUpdate(timestamp, editorName) {
  if (!timestamp) {
    lastUpdateEl.textContent = "Last sync: —";
    return;
  }

  const time = new Date(timestamp).toLocaleTimeString();
  lastUpdateEl.textContent = `Last sync: ${time}`;
}

async function joinCurrentRoom(source = "manual") {
  const targetRoom = normalizeRoom(roomInput.value);
  roomInput.value = targetRoom;

  if (!targetRoom) {
    showRoomError("Generate or enter a valid room number first");
    setStatus("Enter a valid room number", "error", 2200);
    return;
  }

  if (currentRoom && currentRoom === targetRoom && source === "manual") {
    setStatus(`Already in room: ${targetRoom}`, "info", 1800);
    return;
  }

  const previousRoom = currentRoom && currentRoom !== targetRoom ? currentRoom : "";
  if (previousRoom) {
    addRecentRoom(previousRoom);
  }

  shouldAutoRejoin = false;
  clearPendingChanges();

  currentRoom = targetRoom;
  showRoomError("");

  const cachedShared = getCachedRoomShared(currentRoom);
  const cachedRoomName = getCachedRoomName(currentRoom);
  currentRoomName = cachedRoomName || normalizeRoomName(currentRoom, "");
  roomNameInput.value = currentRoomName;

  if (cachedShared) {
    setSharedFromMessage(cachedShared, false, "local");
  } else {
    // If no cache exists for selected room, show empty state until server sync arrives.
    setSharedFromMessage(
      {
        title: "",
        link: "",
        category: "general",
        priority: "normal",
        dueDate: "",
        tags: "",
        note: "",
        text: "",
        code: "",
        attachments: [],
      },
      false,
      "local"
    );
  }

  touchRoomActivity(currentRoom);
  saveLastRoom(currentRoom);
  setLastUpdate(null);
  members = [];
  renderMembers();

  let response;

  try {
    response = await apiRequest("join", { room: currentRoom, clientId });
  } catch (error) {
    if (source === "auto") {
      pendingAutoJoinRoom = targetRoom;
    }
    scheduleReconnect(2000);
    showRoomError("Join failed — retrying connection...");
    setStatus("Retrying room join...", "error", 2800);
    startPolling();
    return;
  }

  addRecentRoom(currentRoom);
  applyRoomState(response);
  startPolling();
  setStatus(`Joined room: ${currentRoom}`, "success", 2200);
  renderRoomInfo();
  updateActionAvailability();
}

async function requestUniqueRoom() {
  if (!connectionReady) {
    setStatus("Connection not ready. Please wait.", "error", 2200);
    return;
  }

  showRoomError("");
  setStatus("Generating room...", "info");
  generateBtn.disabled = true;

  try {
    const previousRoom = currentRoom || normalizeRoom(roomInput.value);
    const response = await apiRequest("generate_match", { clientId });
    const generatedRoom = normalizeRoom(response.room || "");
    if (previousRoom && previousRoom !== generatedRoom) {
      addRecentRoom(previousRoom);
    }
    roomInput.value = generatedRoom;
    currentRoomName = normalizeRoomName(generatedRoom, response.roomName || "");
    roomNameInput.value = currentRoomName;
    cacheRoomName(generatedRoom, currentRoomName);
    matchHintEl.textContent = `Room ${generatedRoom} is ready. Use Copy Link to share it.`;
    await joinCurrentRoom("auto");
    if (currentRoom === generatedRoom) {
      showToast(`Room ${generatedRoom} created & joined`, "success");
    }
  } catch (error) {
    setStatus("Failed to generate room", "error", 2200);
  } finally {
    generateBtn.disabled = false;
    updateActionAvailability();
  }
}

async function sendSharedUpdate(includeAttachments = false, options = {}) {
  const silent = Boolean(options.silent);
  updateStats();

  const cacheRoom = currentRoom || normalizeRoom(roomInput.value);
  if (cacheRoom) {
    cacheRoomShared(cacheRoom, getSharedPayload(true));
  }

  if (applyingRemoteUpdate || !currentRoom) {
    return false;
  }

  try {
    const payload = await apiRequest("update", {
      room: currentRoom,
      clientId,
      shared: getSharedPayload(includeAttachments),
    });

    sharedAttachments = sharedAttachments.map((item) => ({ ...item, pending: false }));
    clearPendingChanges();

    if (payload && typeof payload === "object") {
      applyRoomState(payload);
    }

    if (!silent) {
      setStatus("Changes sent", "success", 2000);
      setTransferStatus("File transfer status: sent");
    }
    return true;
  } catch (error) {
    if (!silent) {
      setStatus("Failed to save latest changes", "error", 2200);
    }
    return false;
  }
}

async function sendAttachmentAdd(attachment, retries = ATTACHMENT_RETRY_COUNT) {
  if (!currentRoom) {
    setStatus("Join room first, then upload files", "error", 2400);
    return false;
  }

  const localDataUrl = attachment.dataUrl;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await apiRequest(
        "attachment_add",
        { room: currentRoom, clientId, attachment },
        "POST",
        0,
        { softFail: true }
      );
      applyRoomState(response);
      sharedAttachments = sharedAttachments.map((item) =>
        item.id === attachment.id ? { ...item, dataUrl: localDataUrl, pending: false, uploading: false } : item
      );
      renderAttachmentList();
      return true;
    } catch (error) {
      if (attempt < retries) {
        await sleep(1000 * (attempt + 1));
      }
    }
  }

  const errText = "Upload failed — try a smaller file or increase PHP post_max_size on the server";
  setStatus(errText, "error", 3500);
  showUploadError(errText);
  return false;
}

async function sendAttachmentRemove(attachmentId) {
  if (!currentRoom) {
    setStatus("Cannot remove file while disconnected", "error", 2200);
    return false;
  }

  try {
    const response = await apiRequest("attachment_remove", {
      room: currentRoom,
      clientId,
      attachmentId,
    });
    applyRoomState(response);
    return true;
  } catch (error) {
    setStatus("Failed to remove file", "error", 2200);
    return false;
  }
}

async function sendRoomNameUpdate() {
  if (!currentRoom) {
    setStatus("Join room first to set room name", "error", 2200);
    return;
  }

  const nextName = normalizeRoomName(currentRoom, roomNameInput.value);
  roomNameInput.value = nextName;
  currentRoomName = nextName;
  cacheRoomName(currentRoom, nextName);
  renderRoomInfo();

  try {
    const response = await apiRequest("room_name_update", {
      room: currentRoom,
      clientId,
      roomName: nextName,
    });
    applyRoomState(response);
    setStatus(`Room name saved: ${nextName}`, "success", 2200);
  } catch (error) {
    setStatus("Failed to save room name", "error", 2200);
  }
}

async function connect() {
  try {
    await apiRequest("ping", {}, "GET");
    connectionReady = true;
    setStatus(currentRoom ? `Connected · Room ${currentRoom}` : "Connected", "success");
    updateConnectionBadge();
    updateActionAvailability();
    matchHintEl.textContent = "Click Generate or open an invite link to join a room.";

    if (pendingAutoJoinRoom && !currentRoom) {
      roomInput.value = pendingAutoJoinRoom;
      const roomToJoin = pendingAutoJoinRoom;
      await joinCurrentRoom("auto");
      if (currentRoom === roomToJoin) {
        pendingAutoJoinRoom = "";
        setStatus(`Auto joined room: ${roomToJoin}`, "success", 2200);
      } else {
        scheduleReconnect(1800);
      }
    } else if (currentRoom) {
      startPolling();
    }
  } catch (error) {
    connectionReady = false;
    setStatus("PHP server unavailable. Retrying...", "error");
    updateActionAvailability();
    scheduleReconnect(1500);
  }
}

async function clearAllShared() {
  const selectedRoom = currentRoom || normalizeRoom(roomInput.value);

  if (!selectedRoom) {
    showRoomError("Enter or join a room first");
    setStatus("No room selected to clear", "error", 2200);
    return;
  }

  const ok = window.confirm("Clear All will empty all shared data in this room. Continue?");
  if (!ok) {
    return;
  }

  titleInput.value = "";
  linkInput.value = "";
  categoryInput.value = "general";
  priorityInput.value = "normal";
  dueDateInput.value = "";
  tagsInput.value = "";
  noteInput.value = "";
  textArea.value = "";
  codeInput.value = "";
  sharedAttachments = [];
  setTransferStatus("File transfer status: idle");
  removeRoomCache(selectedRoom);
  renderAttachmentList();

  if (currentRoom) {
    const sent = await sendSharedUpdate(true);
    if (sent) {
      setStatus("Room content cleared", "success", 2200);
    }
  } else {
    updateStats();
    setStatus("Local cached room data cleared", "success", 2200);
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => {
      if (!event.lengthComputable) {
        return;
      }

      const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
      uploadProgressBar.style.width = `${percent}%`;
      uploadProgressText.textContent = `Uploading ${file.name}: ${percent}%`;
    };

    reader.onload = () => {
      uploadProgressBar.style.width = "100%";
      uploadProgressText.textContent = `Uploaded ${file.name}`;
      resolve({
        id: `att_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`,
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        dataUrl: String(reader.result || ""),
        ownerId: clientId,
      });
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

async function processFiles(fileList) {
  const files = Array.from(fileList || []);
  showUploadError("");

  if (!currentRoom) {
    showUploadError("Join a room first, then upload files");
    setStatus("Join room first, then upload files", "error", 2200);
    setTransferStatus("Transfer: failed (not joined)");
    return;
  }

  let uploadedCount = 0;
  let failedCount = 0;

  for (const file of files) {
    if (sharedAttachments.length >= MAX_ATTACHMENTS) {
      showUploadError(`Max ${MAX_ATTACHMENTS} files allowed`);
      failedCount += 1;
      break;
    }

    if (file.size > MAX_ATTACHMENT_BYTES) {
      showUploadError(`${file.name} bahut bari hai (max 30MB)`);
      failedCount += 1;
      continue;
    }

    uploadProgressBar.style.width = "0%";
    uploadProgressText.textContent = `Preparing ${file.name}...`;
    setTransferStatus(`Transfer: sending ${file.name}...`);
    updateSyncBadge("syncing");

    const tempId = `att_${Math.random().toString(36).slice(2, 10)}`;
    sharedAttachments.push({
      id: tempId,
      name: file.name,
      size: file.size,
      mimeType: file.type || "application/octet-stream",
      ownerId: clientId,
      uploading: true,
      dataUrl: "",
    });
    renderAttachmentList();

    try {
      const attachment = await readFileAsDataUrl(file);
      sharedAttachments = sharedAttachments.filter((item) => item.id !== tempId);
      const uploaded = await sendAttachmentAdd(attachment);
      if (uploaded) {
        uploadedCount += 1;
        setTransferStatus(`Transfer: ${file.name} shared`);
      } else {
        failedCount += 1;
        showUploadError(`Upload failed: ${file.name}`);
      }
    } catch (error) {
      sharedAttachments = sharedAttachments.filter((item) => item.id !== tempId);
      renderAttachmentList();
      showUploadError(`Failed: ${file.name}`);
      failedCount += 1;
    }
  }

  renderAttachmentList();
  updateStats();
  updateActionAvailability();

  if (uploadedCount > 0 && failedCount === 0) {
    setStatus(`${uploadedCount} file(s) shared with the room`, "success", 2500);
  } else if (uploadedCount > 0 && failedCount > 0) {
    setStatus(`${uploadedCount} sent, ${failedCount} failed`, "error", 2800);
  } else if (failedCount > 0) {
    setStatus("Upload failed — please try again", "error", 2500);
    setTransferStatus("Transfer: failed");
  } else {
    uploadProgressBar.style.width = "0%";
    uploadProgressText.textContent = "Ready to upload";
  }
}

async function copyInviteLink() {
  const roomCode = currentRoom || normalizeRoom(roomInput.value);
  if (!roomCode) {
    showRoomError("Generate or join a room first");
    return;
  }

  try {
    await navigator.clipboard.writeText(getInviteLink(roomCode));
    setStatus("Invite link copied!", "success", 2200);
    showRoomError("");
  } catch (error) {
    setStatus("Clipboard blocked — copy manually", "error", 2500);
  }
}

function openFilePicker() {
  if (!currentRoom) {
    showToast("Join a room first", "error");
    return;
  }
  fileInput.click();
}

joinBtn.addEventListener("click", () => {
  void joinCurrentRoom("manual");
});
generateBtn.addEventListener("click", () => {
  void requestUniqueRoom();
});
if (copyLinkBtn) {
  copyLinkBtn.addEventListener("click", () => {
    void copyInviteLink();
  });
}
copyRoomBtn.addEventListener("click", async () => {
  const roomCode = currentRoom || normalizeRoom(roomInput.value);
  if (!roomCode) {
    showRoomError("No room number to copy");
    setStatus("No room number to copy", "error", 2200);
    return;
  }

  try {
    await navigator.clipboard.writeText(roomCode);
    setStatus(`Room number copied: ${roomCode}`, "success", 2200);
    showRoomError("");
  } catch (error) {
    setStatus("Clipboard blocked by browser", "error", 2500);
  }
});

roomInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    void joinCurrentRoom("manual");
  }
});

roomInput.addEventListener("focus", () => {
  userEditingRoomInput = true;
});

roomInput.addEventListener("blur", () => {
  userEditingRoomInput = false;
});

roomInput.addEventListener("input", () => {
  const normalized = normalizeRoom(roomInput.value);
  if (roomInput.value !== normalized) {
    roomInput.value = normalized;
  }

  if (!normalized) {
    if (currentRoom) {
      stopPolling();
      currentRoom = "";
      currentRoomName = "";
      members = [];
      onlineCount = 0;
      pendingAutoJoinRoom = "";
      shouldAutoRejoin = false;
      saveLastRoom("");
      showRoomError("");
      setLastUpdate(null);
      renderMembers();
      renderRoomInfo();
      setStatus("Room cleared. Enter or generate a new room number.", "info", 2200);
    } else {
      pendingAutoJoinRoom = "";
      saveLastRoom("");
    }
    updateActionAvailability();
    return;
  }

  if (normalized) {
    saveLastRoom(normalized);
    if (!userEditingRoomName && !currentRoom) {
      const cachedRoomName = getCachedRoomName(normalized);
      roomNameInput.value = cachedRoomName || normalizeRoomName(normalized, "");
      currentRoomName = roomNameInput.value;
    }
    const cachedShared = getCachedRoomShared(normalized);
    if (cachedShared && !currentRoom) {
      setSharedFromMessage(cachedShared, false, "local");
      setStatus("Cached room data loaded (local)", "info", 2200);
    }
  }

  updateActionAvailability();
});

saveRoomNameBtn.addEventListener("click", sendRoomNameUpdate);
roomNameInput.addEventListener("focus", () => {
  userEditingRoomName = true;
});

roomNameInput.addEventListener("blur", () => {
  userEditingRoomName = false;
});

roomNameInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    void sendRoomNameUpdate();
  }
});

[titleInput, linkInput, categoryInput, priorityInput, dueDateInput, tagsInput, noteInput, textArea, codeInput].forEach((el) => {
  el.addEventListener("input", () => {
    updateStats();
    markPendingChanges("");
  });
});

if (sendUpdateBtn) {
  sendUpdateBtn.addEventListener("click", async () => {
    const sent = await sendSharedUpdate(false);
    if (sent) {
      uploadProgressText.textContent = "No upload in progress";
      uploadProgressBar.style.width = "0%";
    }
  });
}

fileInput.addEventListener("change", async () => {
  await processFiles(fileInput.files);
  fileInput.value = "";
});

if (browseFilesBtn) {
  browseFilesBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openFilePicker();
  });
}

dropZone.addEventListener("click", () => {
  openFilePicker();
});

dropZone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    openFilePicker();
  }
});

dropZone.addEventListener("dragover", (event) => {
  event.preventDefault();
  dropZone.classList.add("active");
});

dropZone.addEventListener("dragleave", () => {
  dropZone.classList.remove("active");
});

dropZone.addEventListener("drop", async (event) => {
  event.preventDefault();
  dropZone.classList.remove("active");
  await processFiles(event.dataTransfer ? event.dataTransfer.files : []);
});

copyBtn.addEventListener("click", async () => {
  const allData = [
    `Match Number: ${currentRoom || "-"}`,
    `Title: ${titleInput.value}`,
    `Link: ${linkInput.value}`,
    `Category: ${categoryInput.value}`,
    `Priority: ${priorityInput.value}`,
    `Due Date: ${dueDateInput.value}`,
    `Tags: ${tagsInput.value}`,
    `Files: ${sharedAttachments.map((item) => item.name).join(", ")}`,
    "",
    "Note:",
    noteInput.value,
    "",
    "Text:",
    textArea.value,
    "",
    "Code:",
    codeInput.value,
  ].join("\n");

  try {
    await navigator.clipboard.writeText(allData);
    setStatus("All shared data copied", "success", 2200);
  } catch (error) {
    setStatus("Clipboard blocked by browser", "error", 2500);
  }
});

clearBtn.addEventListener("click", () => {
  void clearAllShared();
});

document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    if (currentRoom && hasPendingChanges && !sendUpdateBtn.disabled) {
      event.preventDefault();
      void sendSharedUpdate(false);
    }
  }
});

document.addEventListener("visibilitychange", () => {
  documentVisible = document.visibilityState === "visible";
  restartPollingWithInterval();
  if (documentVisible && currentRoom) {
    void pollCurrentRoom();
    if (!connectionReady) {
      scheduleReconnect(400);
    }
  }
});

window.addEventListener("online", () => {
  showToast("Internet connected — syncing...", "info");
  scheduleReconnect(300);
});

window.addEventListener("offline", () => {
  connectionReady = false;
  updateConnectionBadge();
  setStatus("No internet — changes saved locally", "error");
  showToast("Offline — changes will sync when reconnected", "error", 4000);
});

window.addEventListener("beforeunload", (event) => {
  if (hasPendingChanges && currentRoom) {
    event.preventDefault();
    event.returnValue = "";
  }
  clearAttachmentObjectUrls();
});

function getRoomFromUrl() {
  try {
    return normalizeRoom(new URL(window.location.href).searchParams.get("room") || "");
  } catch (error) {
    return "";
  }
}

recentJoinedRooms = loadRecentRooms();
renderRecentRooms();

roomCache = loadRoomCache();
pruneExpiredRoomCache();

const urlRoom = getRoomFromUrl();
const lastRoom = urlRoom || getLastRoom();
if (lastRoom) {
  pendingAutoJoinRoom = lastRoom;
  roomInput.value = lastRoom;
  const cachedRoomName = getCachedRoomName(lastRoom);
  roomNameInput.value = cachedRoomName || normalizeRoomName(lastRoom, "");
  currentRoomName = roomNameInput.value;
  const cachedShared = getCachedRoomShared(lastRoom);
  if (cachedShared) {
    setSharedFromMessage(cachedShared, false, "local");
    setTransferStatus("Transfer: restored from cache");
  }
  if (urlRoom) {
    matchHintEl.textContent = `Room ${urlRoom} loaded from invite link — auto-joining when connected.`;
  } else {
    setStatus("Previous room restored. Auto-joining...", "info", 2600);
  }
}

updateStats();
renderRoomInfo();
renderMembers();
renderAttachmentList();
updateConnectionBadge();
updateSyncBadge("idle");
updateActionAvailability();
void connect();

setInterval(pruneExpiredRoomCache, 60 * 1000);
