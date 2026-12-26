/**
 * Pure state and sync helpers for the operator support chat console (B3).
 *
 * Replaces the 5-second `setInterval` poll on `admin_list_support_conversations`
 * (which wrote ~720 `admin.support.conversations_listed` audit rows/hour per
 * open tab) with RLS-scoped Supabase Realtime updates, single-flight manual
 * refresh, and a single catch-up refresh on reconnect.
 *
 * Security note: server-side audit logging on all four support RPCs remains
 * unchanged. Meaningful actions (`admin_support_reply`,
 * `admin_support_set_status`) still go through the audited RPCs directly.
 */

export interface AdminConversation {
  id: string;
  visitor_id: string;
  visitor_name: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface AdminChatMessage {
  id: string;
  conversation_id: string;
  sender: 'visitor' | 'agent';
  content: string;
  created_at: string;
}

export type RealtimeChannelState = 'connecting' | 'live' | 'unavailable';

export type ConversationRealtimeEvent = {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE' | string;
  new?: Partial<AdminConversation> | null;
  old?: Partial<AdminConversation> | null;
};

function sortConversations(list: AdminConversation[]): AdminConversation[] {
  return [...list].sort((a, b) => {
    const tA = Date.parse(a.updated_at || a.created_at || '');
    const tB = Date.parse(b.updated_at || b.created_at || '');
    const vA = Number.isNaN(tA) ? 0 : tA;
    const vB = Number.isNaN(tB) ? 0 : tB;
    if (vB !== vA) return vB - vA;
    return a.id.localeCompare(b.id);
  });
}

function isConversationRecord(row: unknown): row is AdminConversation {
  if (!row || typeof row !== 'object') return false;
  const r = row as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.visitor_id === 'string' &&
    typeof r.status === 'string' &&
    typeof r.created_at === 'string' &&
    typeof r.updated_at === 'string'
  );
}

/**
 * Apply an RLS-scoped `chat_conversations` Realtime payload directly to local
 * state so live updates never require an audited list RPC call.
 */
export function applyConversationRealtimeEvent(
  current: AdminConversation[],
  payload: ConversationRealtimeEvent,
): AdminConversation[] {
  if (payload.eventType === 'DELETE') {
    const oldId = payload.old?.id;
    if (typeof oldId !== 'string' || !oldId) return current;
    return current.filter((c) => c.id !== oldId);
  }

  if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
    if (!isConversationRecord(payload.new)) return current;
    const nextRow: AdminConversation = {
      id: payload.new.id,
      visitor_id: payload.new.visitor_id,
      visitor_name: payload.new.visitor_name ?? null,
      status: payload.new.status,
      created_at: payload.new.created_at,
      updated_at: payload.new.updated_at,
    };
    const exists = current.some((c) => c.id === nextRow.id);
    const updated = exists
      ? current.map((c) => (c.id === nextRow.id ? nextRow : c))
      : [...current, nextRow];
    return sortConversations(updated);
  }

  return current;
}

/**
 * Merge a `chat_messages` Realtime INSERT into the currently open thread.
 * Guards against cross-conversation payloads, deduplicates by id, and
 * replaces a matching optimistic `temp_*` entry.
 */
export function mergeRealtimeMessage(
  current: AdminChatMessage[],
  selectedConversationId: string,
  incoming: unknown,
): AdminChatMessage[] {
  if (!incoming || typeof incoming !== 'object') return current;
  const m = incoming as Record<string, unknown>;
  if (
    typeof m.id !== 'string' ||
    typeof m.conversation_id !== 'string' ||
    (m.sender !== 'visitor' && m.sender !== 'agent') ||
    typeof m.content !== 'string' ||
    typeof m.created_at !== 'string'
  ) {
    return current;
  }
  if (m.conversation_id !== selectedConversationId) return current;

  const msg: AdminChatMessage = {
    id: m.id,
    conversation_id: m.conversation_id,
    sender: m.sender,
    content: m.content,
    created_at: m.created_at,
  };

  if (current.some((existing) => existing.id === msg.id)) return current;

  const tempIndex = current.findIndex(
    (existing) =>
      existing.id.startsWith('temp_') &&
      existing.sender === msg.sender &&
      existing.content === msg.content,
  );
  if (tempIndex >= 0) {
    const next = [...current];
    next[tempIndex] = msg;
    return next;
  }

  return [...current, msg];
}

/**
 * Tracks whether a Realtime channel experienced a failure (including BEFORE
 * its first SUBSCRIBED event) so recovery always triggers exactly one
 * catch-up refresh, while a healthy initial SUBSCRIBED does not.
 */
export function createChannelReconnectTracker(options: {
  onReconnect: () => void;
  onStatusChange?: (status: RealtimeChannelState) => void;
}) {
  let stopped = false;
  let needsCatchUp = false;
  let status: RealtimeChannelState = 'connecting';

  const setStatus = (next: RealtimeChannelState) => {
    status = next;
    if (!stopped) options.onStatusChange?.(next);
  };

  const handleStatus = (channelStatus: string): void => {
    if (stopped) return;
    if (channelStatus === 'SUBSCRIBED') {
      const shouldCatchUp = needsCatchUp;
      needsCatchUp = false;
      setStatus('live');
      if (shouldCatchUp) {
        options.onReconnect();
      }
      return;
    }
    if (
      channelStatus === 'CHANNEL_ERROR' ||
      channelStatus === 'TIMED_OUT' ||
      channelStatus === 'CLOSED'
    ) {
      needsCatchUp = true;
      setStatus('unavailable');
    }
  };

  const stop = (): void => {
    stopped = true;
  };

  const isLive = (): boolean => status === 'live';

  return { handleStatus, stop, isLive };
}

/**
 * Guard preventing a late response for conversation A from mutating UI state
 * after the operator switched to conversation B (or unmounted).
 */
export function shouldApplyThreadUpdate(
  requestConversationId: string,
  activeConversationId: string | null,
  isMounted: boolean,
): boolean {
  return isMounted && activeConversationId !== null && requestConversationId === activeConversationId;
}

/**
 * Reconcile an optimistic reply message with its server-assigned id, only if
 * the operator is still viewing the conversation the reply was sent to.
 */
export function reconcileOptimisticReply(
  current: AdminChatMessage[],
  tempId: string,
  serverMessageId: string | null,
  requestConversationId: string,
  activeConversationId: string | null,
): AdminChatMessage[] {
  if (activeConversationId === null || requestConversationId !== activeConversationId) {
    return current;
  }
  if (!serverMessageId) return current;
  if (current.some((m) => m.id === serverMessageId)) {
    return current.filter((m) => m.id !== tempId);
  }
  return current.map((m) => (m.id === tempId ? { ...m, id: serverMessageId } : m));
}

export interface ConversationSyncOptions {
  fetchList: () => Promise<void>;
  onStatusChange?: (status: RealtimeChannelState) => void;
}

/**
 * Single-flight, event-driven refresh controller for the operator conversation
 * list (no periodic polling timer).
 *
 * - `start()` performs one initial fetch.
 * - `refresh()` coalesces concurrent calls so rapid clicks or reconnect events
 *   never trigger duplicate audited RPC calls.
 * - `handleChannelStatus()` performs exactly one catch-up refresh when
 *   Realtime reaches SUBSCRIBED after ANY prior failure (including before
 *   the first successful subscription), and zero extra calls on a healthy
 *   initial connect.
 */
export function createConversationSyncController(options: ConversationSyncOptions) {
  let stopped = false;
  let inFlight: Promise<void> | null = null;

  const refresh = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight) return inFlight;

    let task: Promise<void>;
    try {
      task = Promise.resolve(options.fetchList());
    } catch (err) {
      task = Promise.reject(err);
    }
    inFlight = task.finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const reconnectTracker = createChannelReconnectTracker({
    onReconnect: () => {
      void refresh().catch(() => {});
    },
    onStatusChange: options.onStatusChange,
  });

  const start = (): Promise<void> => {
    stopped = false;
    return refresh();
  };

  const handleChannelStatus = (channelStatus: string): void => {
    reconnectTracker.handleStatus(channelStatus);
  };

  const stop = (): void => {
    stopped = true;
    reconnectTracker.stop();
  };

  const isLive = (): boolean => reconnectTracker.isLive();

  return { start, refresh, handleChannelStatus, stop, isLive };
}
