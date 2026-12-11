// Centralized WebSocket Manager for Live Monitoring & Alerts
class WebSocketClient {
  constructor() {
    this.wsLive = null;
    this.wsNotif = null;
    this.listeners = new Map();
    this.reconnectTimer = null;
    this.intentionalClose = false;
    this.department = "Information Technology";
  }

  getWsBaseUrl() {
    const customBackend = localStorage.getItem("mymonitor_backend_url");
    if (customBackend) {
      return customBackend.replace(/^http/, "ws").replace(/\/api\/?$/, "");
    }
    const isLocal = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (isLocal) {
      return "ws://localhost:8000";
    }
    return "wss://mymonitorxx-backend.onrender.com";
  }

  async connect(department = "Information Technology", userId = null) {
    this.department = department;
    this.intentionalClose = false;
    const wsBase = this.getWsBaseUrl();

    // Authenticate WebSocket stream with Firebase ID token (JWT) or sessionStorage token
    let token = "";
    if (window.FirebaseAuth && typeof window.FirebaseAuth.getIdToken === "function") {
      try {
        token = await window.FirebaseAuth.getIdToken();
      } catch (e) {}
    }
    if (!token) {
      token = sessionStorage.getItem("mymonitor_token") || "";
    }

    if (!userId) {
      const user = (window.appState && window.appState.currentUser) ? window.appState.currentUser : null;
      userId = user ? (user.email || user.id) : null;
    }

    if (!userId) {
      console.log("[WS] Skipping WebSocket connection until user is authenticated.");
      return;
    }

    const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : "";

    // 1. Live Monitoring Room Connection
    try {
      if (this.wsLive) {
        this.wsLive.onclose = null;
        this.wsLive.close();
      }
      this.wsLive = new WebSocket(`${wsBase}/ws/live/${encodeURIComponent(department)}${tokenQuery}`);
      
      this.wsLive.onopen = () => {
        console.log(`[WS] Connected to Live Monitoring Room for ${department} (JWT Authenticated)`);
      };

      this.wsLive.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          this.dispatch("live_update", payload);
          if (payload.type === "TOPIC_UPDATE") {
            this.dispatch("topic_update", payload);
          } else if (payload.type === "TOPIC_DELETED") {
            this.dispatch("topic_deleted", payload);
          } else if (payload.type === "DUTY_REPORT_UPDATE") {
            this.dispatch("duty_report_update", payload);
          } else if (payload.type === "CHECK_IN_UPDATE" || payload.type === "STATUS_UPDATE") {
            this.dispatch("check_in_update", payload);
          } else if (payload.type === "LEAVE_STATUS_UPDATE" || payload.type === "LEAVE_APPROVED") {
            this.dispatch("leave_status_update", payload);
          }
        } catch (e) {
          console.warn("[WS] Non-JSON live message:", event.data);
        }
      };

      this.wsLive.onclose = (event) => {
        if (this.intentionalClose || event.code === 1008) {
          console.warn(`[WS] Live monitoring channel closed (code ${event.code}). Not reconnecting.`);
          return;
        }
        console.warn("[WS] Live monitoring channel disconnected. Reconnecting in 3s...");
        this.scheduleReconnect();
      };
    } catch (err) {
      console.warn("[WS] Live channel connection failed:", err);
    }

    // 2. Personal Notification Stream
    try {
      if (this.wsNotif) {
        this.wsNotif.onclose = null;
        this.wsNotif.close();
      }
      this.wsNotif = new WebSocket(`${wsBase}/ws/notifications/${encodeURIComponent(userId)}${tokenQuery}`);
      
      this.wsNotif.onopen = () => {
        console.log(`[WS] Connected to personal alerts stream for ${userId} (JWT Authenticated)`);
      };

      this.wsNotif.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          this.dispatch("notification", payload);
          if (typeof window.showToast === "function") {
            window.showToast(payload.data?.message || "New Campus Alert!", "info");
          }
        } catch (e) {
          console.warn("[WS] Non-JSON notification message:", event.data);
        }
      };

      this.wsNotif.onclose = (event) => {
        if (this.intentionalClose || event.code === 1008) {
          console.warn(`[WS] Notifications channel closed (code ${event.code}). Not reconnecting.`);
          return;
        }
        console.warn("[WS] Notifications channel disconnected. Reconnecting in 3s...");
        this.scheduleReconnect();
      };
    } catch (err) {
      console.warn("[WS] Notifications channel connection failed:", err);
    }
  }

  disconnect() {
    this.intentionalClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.wsLive) {
      this.wsLive.onclose = null;
      this.wsLive.close();
      this.wsLive = null;
    }
    if (this.wsNotif) {
      this.wsNotif.onclose = null;
      this.wsNotif.close();
      this.wsNotif = null;
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // Pass current user identity so reconnected stream isn't anonymous
      const user = (window.appState && window.appState.currentUser) ? window.appState.currentUser : null;
      const userId = user ? (user.email || user.id) : null;
      this.connect(this.department, userId);
    }, 3000);
  }

  on(eventType, callback) {
    if (!this.listeners.has(eventType)) {
      this.listeners.set(eventType, []);
    }
    this.listeners.get(eventType).push(callback);
  }

  dispatch(eventType, data) {
    if (this.listeners.has(eventType)) {
      this.listeners.get(eventType).forEach((cb) => {
        try { cb(data); } catch (e) { console.error("[WS Dispatch Error]:", e); }
      });
    }
  }
}

window.WSClient = new WebSocketClient();
