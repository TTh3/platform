import { useState, useCallback, useRef, useEffect } from "react";
import { AGENT_URL, API_URL, authHeaders, getSession } from "../lib/api";
import { VAPID_PUBLIC_KEY, urlBase64ToUint8Array } from "../lib/push";
import {
  addQueuedMessage,
  editQueuedMessage as editQueueItem,
  removeQueuedMessage,
  takeNextQueuedMessage,
  type QueuedMessage,
} from "../lib/messageQueue";
import { useProjects, type Project } from "./useProjects";

export type { Project };

/** The full shape returned by useAgent — for typing components that receive it. */
export type Agent = ReturnType<typeof useAgent>;

export interface ChatMessage {
  role: "user" | "assistant" | "tool" | "system";
  content: string;
}

export interface DeployState {
  phase: string;
  steps?: { name: string; status: string }[];
  appUrl?: string;
  error?: string;
}

export interface AIConfig {
  provider: string;
  model: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
}

interface AgentStreamEvent {
  type: string;
  data: string;
}

const DEFAULT_MSG: ChatMessage[] = [{ role: "system", content: "Describe the app you want to build." }];

export function useAgent() {
  const projectsMgr = useProjects();
  const sessionId = projectsMgr.currentId;
  const [messages, setMessages] = useState<ChatMessage[]>(DEFAULT_MSG);
  const [isStreaming, setIsStreaming] = useState(false);
  // Waiting turns are intentionally UI-local: unlike messages, they have not
  // been sent to the agent and must remain editable/removable until they are.
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessage<AIConfig>[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [tokensIn, setTokensIn] = useState(0);
  const [tokensOut, setTokensOut] = useState(0);
  const [deployState, setDeployState] = useState<DeployState | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  // Set just before loadHistory's setMessages so the D1-sync effect skips that
  // change — loading from the server shouldn't echo straight back to the server.
  const skipNextSyncRef = useRef(false);
  // The request of the turn this view is following. Cleared on a project
  // switch: the agent keeps building server-side, but this view stops following
  // it, so its events can't land in the project now on screen (#589).
  const streamAbortRef = useRef<AbortController | null>(null);
  // Throttle reloads so visibilitychange + focus (which often both fire on
  // return) don't double-hit the server.
  const lastLoadRef = useRef(0);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  // Durable persistence: the agent's Durable Object is the authoritative
  // server-side record (it keeps running and saving even if this device
  // disconnects mid-build). D1 is the cross-device + post-eviction backup,
  // written here 500ms after streaming stops — short enough to feel
  // synchronous, long enough to batch the end-of-turn state burst.
  const d1TimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (skipNextSyncRef.current) { skipNextSyncRef.current = false; return; }
    if (isStreaming || messages.length <= 1 || !sessionId) return;
    if (d1TimerRef.current) clearTimeout(d1TimerRef.current);
    d1TimerRef.current = setTimeout(() => {
      const s = getSession();
      if (!s?.token) return;
      fetch(`${API_URL}/v1/agent/sessions/${sessionId}/messages`, {
        method: "PUT",
        headers: authHeaders(s.token),
        body: JSON.stringify({ messages: messages.slice(-300) }),
      }).catch(() => { /* error UI is future work */ });
    }, 500);
    return () => { if (d1TimerRef.current) clearTimeout(d1TimerRef.current); };
  }, [sessionId, messages, isStreaming]);

  // Flush pending messages on tab close / app background so the 500ms debounce
  // window can't drop the last turn. keepalive lets the PUT outlive the page;
  // a plain PUT is idempotent so an occasional redundant flush is harmless.
  useEffect(() => {
    const flush = () => {
      const sid = sessionIdRef.current;
      const msgs = messagesRef.current;
      if (!sid || msgs.length <= 1 || isStreamingRef.current) return;
      const s = getSession();
      if (!s?.token) return;
      fetch(`${API_URL}/v1/agent/sessions/${sid}/messages`, {
        method: "PUT",
        headers: authHeaders(s.token),
        body: JSON.stringify({ messages: msgs.slice(-300) }),
        keepalive: true,
      }).catch(() => {});
    };
    const onHide = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  // Load authoritative history. Reads the DO first (freshest — includes a turn
  // that finished while this device was backgrounded), falls back to D1 if the
  // DO has evicted (24h idle). Stable across renders; keyed off sessionId only.
  const loadHistory = useCallback(async () => {
    if (!sessionId) { setMessages(DEFAULT_MSG); setDeployState(null); return; }
    if (isStreamingRef.current) return; // never clobber a live stream
    lastLoadRef.current = Date.now();
    const s = getSession();
    if (!s?.token) return;
    setIsLoadingHistory(true);
    setHistoryError(false);
    // The user may switch project while this load is in flight: its result
    // then belongs to a project no longer on screen and must not land (#755).
    const stale = () => sessionIdRef.current !== sessionId;
    let d1Ok = false;
    try {
      // 1. Durable Object — authoritative + freshest.
      const doRes = await fetch(`${AGENT_URL}/session/${sessionId}/history`, { headers: authHeaders() });
      if (stale()) return;
      if (doRes.ok) {
        const data = await doRes.json();
        if (stale()) return;
        const restored = restoreMessages(data.messages || []);
        if (restored.length > 0) {
          if (messagesRef.current.some((m) => m.role === "user") && isStreamingRef.current) return;
          skipNextSyncRef.current = true;
          setMessages(restored);
          setDeployState(data.deployStatus ?? null);
          // Reconcile a deploy that completed while this device was away:
          // the live SSE event that normally flips the project to "deployed"
          // was missed, so sync it from the DO's authoritative state.
          if (data.deployStatus?.phase === "live" && data.appId) {
            projectsMgr.markDeployed(sessionId, data.appId, data.deployStatus.appUrl || "");
          } else if (data.appName) {
            projectsMgr.rename(sessionId, data.appName);
          }
          return;
        }
      }
      // 2. D1 fallback — survives DO eviction.
      const d1Res = await fetch(`${API_URL}/v1/agent/sessions/${sessionId}`, { headers: authHeaders(s.token) });
      if (stale()) return;
      if (d1Res.ok) {
        d1Ok = true;
        const data = (await d1Res.json()) as { session?: { messages?: ChatMessage[]; deployState?: DeployState | null } };
        if (stale()) return;
        const msgs = data.session?.messages;
        if (messagesRef.current.some((m) => m.role === "user")) return;
        skipNextSyncRef.current = true;
        setMessages(msgs?.length ? msgs : DEFAULT_MSG);
        setDeployState(data.session?.deployState ?? null);
      }
      // The DO had no history (it answers an empty list once evicted) and D1
      // failed: no authoritative answer. Showing an empty chat here would let
      // the next turn's save replace the whole saved history (#755).
      if (!d1Ok) setHistoryError(true);
    } catch (err) {
      if (stale()) return;
      if ((err as Error).name !== "AbortError") { console.error("Failed to load history:", err); setHistoryError(true); }
    } finally {
      if (!stale()) setIsLoadingHistory(false);
    }
    // markDeployed/rename are useCallback-stable; depending on the whole
    // projectsMgr object would change identity every render and loop.
  }, [sessionId, projectsMgr.markDeployed, projectsMgr.rename]);

  // Reload on project switch.
  useEffect(() => { loadHistory(); }, [loadHistory]);

  // Reload when the PWA/tab regains focus — this is the "I left mid-build and
  // came back" case. The DO kept working; this surfaces where it got to.
  // visibilitychange + focus often both fire on return, so throttle here
  // (not in loadHistory, which must always run on a project switch).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastLoadRef.current < 2000) return;
      loadHistory();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [loadHistory]);

  const resetUI = useCallback(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    isStreamingRef.current = false;
    setIsStreaming(false);
    setMessages(DEFAULT_MSG);
    setQueuedMessages([]);
    setDeployState(null);
    setTokensIn(0);
    setTokensOut(0);
  }, []);

  const createProject = useCallback((name: string) => {
    const id = projectsMgr.create(name);
    resetUI();
    return id;
  }, [projectsMgr, resetUI]);

  const switchProject = useCallback((id: string) => {
    projectsMgr.switchTo(id);
    resetUI();
  }, [projectsMgr, resetUI]);

  /** Open an existing app in VibeCode (#12): switch to a project already bound
   *  to it, else import the app's repo into a new session. The agent only allows
   *  the app's owner or a platform admin. Resolves to the project id; rejects
   *  with the agent's reason. */
  const openApp = useCallback(async (appId: string): Promise<string> => {
    const existing = projectsMgr.projects.find((p) => p.appId === appId);
    if (existing) {
      switchProject(existing.id);
      return existing.id;
    }
    const id = crypto.randomUUID();
    const res = await fetch(`${AGENT_URL}/session/${id}/import`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ appId }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; appUrl?: string; appName?: string };
    if (!res.ok) throw new Error(data.error || `Could not open ${appId} (HTTP ${res.status})`);
    projectsMgr.addImported(id, appId, data.appUrl || `https://${appId}.freeappstore.online`, data.appName || appId);
    resetUI();
    return id;
  }, [projectsMgr, switchProject, resetUI]);

  // Subscribe to push notifications on first interaction
  const pushAsked = useRef(false);
  const subscribePush = useCallback(async () => {
    if (pushAsked.current || !sessionId) return;
    if (typeof Notification === "undefined" || !("serviceWorker" in navigator)) return;
    pushAsked.current = true;
    try {
      const reg = await navigator.serviceWorker.ready;
      // Permission granted but no subscription means the user turned push off
      // in Settings; subscribing again here would undo that (#590).
      if (Notification.permission === "granted" && !(await reg.pushManager.getSubscription())) return;
      if ((await Notification.requestPermission()) !== "granted") return;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
      await fetch(`${AGENT_URL}/session/${sessionId}/push-subscribe`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(sub.toJSON()),
      });
    } catch { /* push subscription failed — continue without */ }
  }, [sessionId]);

  const streamMessage = useCallback(async (message: string, aiConfig: AIConfig) => {
    if (!sessionId || isStreamingRef.current) return;
    subscribePush();
    // The ref changes synchronously so the auto-advance effect can never
    // start two queued turns during React's state-update window.
    isStreamingRef.current = true;
    setIsStreaming(true);
    const ctrl = new AbortController();
    streamAbortRef.current = ctrl;
    const following = () => streamAbortRef.current === ctrl;
    setMessages((prev) => [...prev, { role: "user", content: message }, { role: "assistant", content: "" }]);
    let assistantText = "";
    let lastEventId: string | null = null;
    // What the turn did, for when it ends without any reply text (#965).
    let toolCalls = 0;
    let deployPhase: string | null = null;
    const noTextSummary = () =>
      deployPhase === "error"
        ? "The build failed. The details are in the build status. Send a message and I'll keep fixing it."
        : toolCalls > 0
          ? "Done. I've made the changes."
          : "I didn't get a reply that time. Please send your message again.";

    // Update the LAST assistant message in the array
    const updateAssistant = (content: string) => {
      if (!following()) return;
      setMessages((prev) => {
        const updated = [...prev];
        for (let i = updated.length - 1; i >= 0; i--) {
          if (updated[i].role === "assistant") {
            updated[i] = { role: "assistant", content };
            break;
          }
        }
        return updated;
      });
    };

    const handleStreamEvent = (evt: AgentStreamEvent) => {
      if (!following()) return;
      switch (evt.type) {
        case "text":
          assistantText += evt.data;
          updateAssistant(assistantText);
          break;
        case "tool_call": {
          toolCalls++;
          const tc = JSON.parse(evt.data);
          setMessages((prev) => [...prev, { role: "tool", content: toolLabel(tc) }]);
          break;
        }
        case "tool_result": {
          const tr = JSON.parse(evt.data);
          if (tr.tool === "deploy") setDeployState({ phase: "provisioning", steps: [] });
          break;
        }
        case "usage": {
          const u = JSON.parse(evt.data);
          if (u.input) setTokensIn((p) => p + u.input);
          if (u.output) setTokensOut((p) => p + u.output);
          break;
        }
        case "deploy_status": {
          const ds = JSON.parse(evt.data);
          deployPhase = ds.phase ?? null;
          setDeployState(ds);
          if (ds.phase === "live" && ds.appUrl && sessionId) {
            const host = ds.appUrl.replace("https://", "").split("/")[0].split(".")[0];
            projectsMgr.markDeployed(sessionId, host, ds.appUrl);
            if (document.hidden && Notification.permission === "granted") {
              new Notification("Build complete!", { body: ds.appUrl, icon: "/icons/icon-192.png" });
            }
          }
          if (ds.phase === "error" && document.hidden && Notification.permission === "granted") {
            new Notification("Build failed", { body: ds.error?.slice(0, 100) || "Check VibeCode for details", icon: "/icons/icon-192.png" });
          }
          break;
        }
        case "error":
          assistantText += `\nError: ${evt.data}`;
          updateAssistant(assistantText);
          break;
      }
    };

    const readAgentStream = async (res: Response) => {
      if (!res.body) throw new Error("Empty response body");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      const processBlock = (block: string) => {
        let id: string | null = null;
        const data: string[] = [];
        for (const rawLine of block.split("\n")) {
          const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
          if (line.startsWith("id:")) id = line.slice(3).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        }
        if (data.length === 0) return;
        let evt: AgentStreamEvent;
        try {
          evt = JSON.parse(data.join("\n"));
        } catch {
          return;
        }
        if (id) lastEventId = id;
        handleStreamEvent(evt);
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const blocks = buf.split(/\n\n/);
        buf = blocks.pop() || "";
        for (const block of blocks) processBlock(block);
      }
      if (buf.trim()) processBlock(buf);
    };

    const reconnectLive = async () => {
      const headers = authHeaders();
      if (lastEventId) headers["Last-Event-ID"] = lastEventId;
      const res = await fetch(`${AGENT_URL}/session/${sessionId}/live`, { method: "GET", headers, signal: ctrl.signal });
      if (!res.ok) throw new Error(`Live reconnect failed (${res.status})`);
      await readAgentStream(res);
    };

    try {
      const res = await fetch(`${AGENT_URL}/session/${sessionId}/chat`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ message, aiConfig }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        if (res.status === 409) {
          await reconnectLive();
          return;
        }
        // The endpoint returns JSON ({error|hint}) on validation failures —
        // show the clean message, not the raw envelope. Matches what the
        // server records via recordErrorTurn so reload looks identical.
        const raw = await res.text();
        let msg = raw;
        try { const j = JSON.parse(raw); msg = j.hint || j.error || raw; } catch { /* plain text */ }
        updateAssistant(`Error: ${msg}`);
        return;
      }

      await readAgentStream(res);
      if (!assistantText) updateAssistant(noTextSummary());
      // Notify when AI response completes while tab is backgrounded
      if (assistantText && document.hidden && Notification.permission === "granted") {
        new Notification("VibeCode", { body: "AI response ready", icon: "/icons/icon-192.png" });
      }
    } catch (err) {
      if (!following()) return;
      const errMsg = (err as Error).message || String(err);
      const isTransient = errMsg.includes("reset") || errMsg.includes("network") || errMsg.includes("Failed to fetch") || errMsg.includes("aborted") || errMsg.includes("ECONNRESET");
      if (isTransient) {
        updateAssistant(`${assistantText}\n\n_Connection lost — reconnecting..._`);
        await new Promise(r => setTimeout(r, 1000));
        try {
          await reconnectLive();
          if (!assistantText) updateAssistant(noTextSummary());
        } catch {
          if (!following()) return;
          await loadHistory();
          updateAssistant(`${assistantText}\n\nConnection interrupted. Reopen this project to resume from the saved build state.`);
        }
      } else {
        updateAssistant(`Connection error: ${errMsg}`);
      }
    } finally {
      if (following()) {
        streamAbortRef.current = null;
        isStreamingRef.current = false;
        setIsStreaming(false);
        // The saved session has the turn's real reply when the stream showed none.
        if (!assistantText) void loadHistory();
      }
    }
  }, [sessionId, subscribePush, projectsMgr, loadHistory]);

  const sendMessage = useCallback(async (message: string, aiConfig: AIConfig) => {
    if (!sessionId || !message.trim()) return;
    if (isStreamingRef.current) {
      setQueuedMessages((queue) => addQueuedMessage(queue, {
        id: crypto.randomUUID(),
        content: message,
        config: aiConfig,
      }));
      return;
    }
    await streamMessage(message, aiConfig);
  }, [sessionId, streamMessage]);

  // Once a turn ends, claim exactly one waiting message and send it. The
  // remaining items stay visible and editable while that newly-started run is
  // in flight, then this effect advances the next one in FIFO order.
  useEffect(() => {
    if (isStreamingRef.current || queuedMessages.length === 0) return;
    const { next, remaining } = takeNextQueuedMessage(queuedMessages);
    if (!next) return;
    setQueuedMessages(remaining);
    if (next.content.trim()) void streamMessage(next.content, next.config);
  }, [queuedMessages, streamMessage]);

  const editQueuedMessage = useCallback((id: string, content: string) => {
    setQueuedMessages((queue) => editQueueItem(queue, id, content));
  }, []);

  const deleteQueuedMessage = useCallback((id: string) => {
    setQueuedMessages((queue) => removeQueuedMessage(queue, id));
  }, []);

  return {
    messages, queuedMessages, isStreaming, isLoadingHistory, historyError, tokensIn, tokensOut, deployState,
    projects: projectsMgr.projects, currentProjectId: projectsMgr.currentId,
    projectsLoading: projectsMgr.loading, projectsError: projectsMgr.loadError, reloadProjects: projectsMgr.reload,
    sendMessage, editQueuedMessage, deleteQueuedMessage,
    createProject, switchProject, openApp, retryHistory: loadHistory,
  };
}

// ── Helpers ──

// Creator-facing progress copy. Never include tool names, file paths, search
// patterns or tool output — the builder chat is for non-technical creators (#36).
function toolLabel(tc: { name: string }): string {
  switch (tc.name) {
    case "deploy": return "Deploying app...";
    case "push_update": return "Pushing update...";
    case "write_file": return "Writing code...";
    case "read_file": return "Reviewing the app...";
    case "list_files": return "Checking project files...";
    case "delete_file": return "Updating project files...";
    case "run_compliance_check": return "Checking quality...";
    case "search_files": return "Looking through the code...";
    default: return "Working on it...";
  }
}

// The Durable Object stores the rich agent-message format (assistant turns
// carry toolCalls; tool_result rows carry toolResults). Flatten that into the
// UI's {role, content} bubbles, the same shape D1 returns directly.
function restoreMessages(serverMessages: any[]): ChatMessage[] {
  const restored: ChatMessage[] = [];
  for (const m of serverMessages || []) {
    if (m.role === "assistant") {
      if (m.content) restored.push({ role: "assistant", content: m.content });
      for (const tc of m.toolCalls || []) restored.push({ role: "tool", content: toolLabel(tc) });
    } else if (m.role === "user") {
      // Platform-authored prompts (the #37 stall nudge) are not the creator's words.
      if (!m.internal) restored.push({ role: "user", content: m.content });
    } else if (m.role === "system") {
      restored.push({ role: "system", content: m.content });
    }
  }
  return restored;
}
