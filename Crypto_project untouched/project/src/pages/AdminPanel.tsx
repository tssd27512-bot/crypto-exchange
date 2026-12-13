/**
 * Admin-chat hardening — the operator console now authenticates with the
 * ordinary Supabase Auth session (no separate token, no Edge Function).
 *
 * - Signed-out visitors are sent to the normal sign-in page.
 * - Signed-in customers (no operator row) see a "not an operator" notice.
 * - Operators call the database RPCs directly (`admin_list_support_conversations`,
 *   `admin_get_support_conversation`, `admin_support_reply`,
 *   `admin_support_set_status`); each RPC re-authorizes via `assert_operator`
 *   (`support.read` / `support.write`) under the caller's JWT, so this UI
 *   gating is never the security boundary.
 * - The password modal changes only the signed-in operator's OWN Supabase
 *   Auth password (re-authenticate, then `auth.updateUser`).
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Send, MessageCircle, LogOut,
  Search, Clock, CheckCircle2, KeyRound, ArrowLeft, RefreshCw, ShieldAlert,
} from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { useOperator } from '@/hooks/useOperator';

interface Conversation {
  id: string;
  visitor_id: string;
  visitor_name: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

/** Shape returned by admin_list_support_conversations. */
interface ConversationListRow {
  conversation_id: string;
  visitor_id: string;
  visitor_name: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  last_message_at: string | null;
}

interface ChatMessage {
  id: string;
  conversation_id: string;
  sender: 'visitor' | 'agent';
  content: string;
  created_at: string;
}

type ThreadPayload = {
  conversation_id: string;
  visitor_id: string;
  visitor_name: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  messages: Array<{ message_id: string; sender: 'visitor' | 'agent'; content: string; created_at: string }>;
};

function describeRpcError(message: string): string {
  if (message.includes('insufficient_privilege') || message.includes('not a registered operator')) {
    return 'Your operator account is not permitted to do this (support.read/support.write).';
  }
  if (message.includes('is deactivated')) {
    return 'This operator account is deactivated. Contact a superadmin.';
  }
  if (message.includes('JWT') || message.toLowerCase().includes('invalid jwt')) {
    return 'Your session has expired. Please sign in again.';
  }
  return message;
}

export default function AdminPanel() {
  const { signOut } = useAuth();
  const operator = useOperator();

  if (operator.phase === 'loading') {
    return (
      <div className="min-h-screen bg-surface-light dark:bg-surface-dark flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-gray-500 dark:text-gray-400">
          <div className="w-6 h-6 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
          Checking your session…
        </div>
      </div>
    );
  }

  if (operator.phase === 'signed-out') {
    return <Navigate to="/sign-in" replace state={{ from: '/admin' }} />;
  }

  if (operator.phase === 'unavailable') {
    return (
      <NoticeScreen
        title="Operator console unavailable"
        body={`Operator status could not be verified. ${operator.message}`}
        onLogout={() => void signOut()}
      />
    );
  }

  if (operator.phase === 'not-operator') {
    return (
      <NoticeScreen
        title="Not an operator account"
        body="This signed-in account is a customer account, not a support operator. Operator access requires an admin_users row linked to your Supabase Auth user (see supabase/OPERATOR_BOOTSTRAP.md). Customer accounts can never reply, close conversations, or change operator passwords."
        onLogout={() => void signOut()}
      />
    );
  }

  return (
    <AdminDashboard
      role={operator.role}
      canWrite={operator.canWrite}
      onLogout={() => void signOut()}
    />
  );
}

function NoticeScreen({ title, body, onLogout }: { title: string; body: string; onLogout: () => void }) {
  return (
    <div className="min-h-screen bg-surface-light dark:bg-surface-dark flex items-center justify-center p-6">
      <div className="max-w-md rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6 text-center">
        <ShieldAlert className="w-8 h-8 text-amber-500 mx-auto mb-3" />
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">{title}</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">{body}</p>
        <div className="flex items-center justify-center gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to site
          </Link>
          <button
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-brand-600 text-white hover:bg-brand-700 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" /> Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

// ============ ADMIN DASHBOARD ============

function AdminDashboard({ role, canWrite, onLogout }: { role: string | null; canWrite: boolean; onLogout: () => void }) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [replyText, setReplyText] = useState('');
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  // List conversations via the audited operator RPC (support.read).
  const fetchConversations = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_list_support_conversations', {
      p_status: null,
      p_limit: 200,
      p_offset: 0,
    });
    if (error) {
      setActionError(describeRpcError(error.message));
    } else {
      const rows = (data ?? []) as ConversationListRow[];
      setConversations(
        rows.map((r) => ({
          id: r.conversation_id,
          visitor_id: r.visitor_id,
          visitor_name: r.visitor_name,
          status: r.status,
          created_at: r.created_at,
          updated_at: r.updated_at,
        })),
      );
    }
    setLoading(false);
  }, []);

  // Load one thread via the audited operator RPC (support.read).
  const fetchMessages = useCallback(async (convId: string) => {
    const { data, error } = await supabase.rpc('admin_get_support_conversation', {
      p_conversation_id: convId,
    });
    if (error) {
      setActionError(describeRpcError(error.message));
      return;
    }
    const thread = data as ThreadPayload;
    setMessages(
      (thread.messages ?? []).map((m) => ({
        id: m.message_id,
        conversation_id: thread.conversation_id,
        sender: m.sender,
        content: m.content,
        created_at: m.created_at,
      })),
    );
  }, []);

  useEffect(() => {
    void fetchConversations();
  }, [fetchConversations]);

  // Poll conversations every 5 seconds for new ones
  useEffect(() => {
    const interval = setInterval(() => void fetchConversations(), 5000);
    return () => clearInterval(interval);
  }, [fetchConversations]);

  useEffect(() => {
    if (selectedId) {
      void fetchMessages(selectedId);
    } else {
      setMessages([]);
    }
  }, [selectedId, fetchMessages]);

  // Realtime: delivery follows the chat SELECT RLS policies, so an operator
  // only receives payloads for conversations they may read.
  useEffect(() => {
    if (!selectedId) return;

    const channel = supabase
      .channel(`admin:${selectedId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chat_messages',
          filter: `conversation_id=eq.${selectedId}`,
        },
        (payload) => {
          const newMsg = payload.new as ChatMessage;
          setMessages((prev) => {
            if (prev.some((m) => m.id === newMsg.id)) return prev;
            return [...prev, newMsg];
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [selectedId]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  const handleReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyText.trim() || !selectedId) return;

    const content = replyText.trim();
    setReplyText('');
    setActionError(null);

    // Optimistic
    const tempId = `temp_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        conversation_id: selectedId,
        sender: 'agent',
        content,
        created_at: new Date().toISOString(),
      },
    ]);

    // support.write is enforced inside the RPC; canWrite only gates the UI.
    const { error } = await supabase.rpc('admin_support_reply', {
      p_conversation_id: selectedId,
      p_content: content,
    });
    if (error) {
      setActionError(describeRpcError(error.message));
      void fetchMessages(selectedId);
    }

    void fetchConversations();
  };

  const handleCloseConversation = async () => {
    if (!selectedId) return;
    setActionError(null);
    const { error } = await supabase.rpc('admin_support_set_status', {
      p_conversation_id: selectedId,
      p_status: 'closed',
    });
    if (error) {
      setActionError(describeRpcError(error.message));
    }
    void fetchConversations();
    void fetchMessages(selectedId);
  };

  const filteredConversations = conversations.filter(
    (c) =>
      c.visitor_name?.toLowerCase().includes(search.toLowerCase()) ||
      c.visitor_id.toLowerCase().includes(search.toLowerCase()),
  );

  const selectedConversation = conversations.find((c) => c.id === selectedId);

  return (
    <div className="min-h-screen bg-surface-light-2 dark:bg-surface-dark flex transition-colors duration-300">
      {/* Sidebar: Conversation list */}
      <div className="w-80 shrink-0 border-r border-gray-200 dark:border-white/5 bg-white dark:bg-surface-dark-2 flex flex-col h-screen sticky top-0">
        <div className="px-4 py-4 border-b border-gray-200 dark:border-white/5 shrink-0">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-brand-500 to-brand-700 flex items-center justify-center">
                <MessageCircle className="w-4 h-4 text-white" />
              </div>
              <span className="text-sm font-semibold text-gray-900 dark:text-white">Live Chat Admin</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setShowSettings(true)}
                className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-white/5 hover:text-brand-600 dark:hover:text-brand-400 transition-colors"
                title="Change my password"
              >
                <KeyRound className="w-4 h-4" />
              </button>
              <button
                onClick={onLogout}
                className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-red-50 dark:hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                title="Logout"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
          <p className="text-[11px] text-gray-400 dark:text-gray-500 mb-2">
            Operator role: <span className="font-medium">{role ?? '—'}</span>
            {canWrite ? '' : ' · read-only (support.read only)'}
          </p>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search conversations..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-brand-500 dark:focus:border-brand-600 transition-all"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading && (
            <div className="flex items-center justify-center py-8">
              <div className="w-6 h-6 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
            </div>
          )}
          {!loading && filteredConversations.length === 0 && (
            <div className="text-center py-8 px-4">
              <MessageCircle className="w-10 h-10 text-gray-300 dark:text-gray-600 mx-auto mb-2" />
              <p className="text-sm text-gray-400 dark:text-gray-600">No conversations yet</p>
            </div>
          )}
          {filteredConversations.map((conv) => (
            <button
              key={conv.id}
              onClick={() => setSelectedId(conv.id)}
              className={`w-full text-left px-4 py-3 border-b border-gray-100 dark:border-white/5 transition-colors ${
                selectedId === conv.id
                  ? 'bg-brand-50 dark:bg-brand-950/30'
                  : 'hover:bg-gray-50 dark:hover:bg-white/5'
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm font-medium text-gray-900 dark:text-white truncate">
                  {conv.visitor_name || 'Anonymous'}
                </span>
                {conv.status === 'open' && (
                  <span className="w-2 h-2 rounded-full bg-green-400 shrink-0 ml-2" />
                )}
              </div>
              <div className="flex items-center gap-1.5 text-xs text-gray-400 dark:text-gray-500">
                <Clock className="w-3 h-3" />
                {new Date(conv.updated_at).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Main: Chat area */}
      <div className="flex-1 flex flex-col h-screen">
        {selectedId ? (
          <>
            <div className="px-6 py-4 border-b border-gray-200 dark:border-white/5 bg-white dark:bg-surface-dark-2 flex items-center justify-between shrink-0">
              <div>
                <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                  {selectedConversation?.visitor_name || 'Anonymous'}
                </h2>
                <p className="text-xs text-gray-400 dark:text-gray-500">
                  {selectedConversation?.status === 'open' ? 'Active conversation' : 'Closed'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void fetchConversations()}
                  className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors"
                  title="Refresh"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
                {canWrite && selectedConversation?.status === 'open' && (
                  <button
                    onClick={() => void handleCloseConversation()}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg bg-gray-100 dark:bg-white/5 text-gray-600 dark:text-gray-400 hover:bg-red-50 dark:hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                  >
                    Close
                  </button>
                )}
              </div>
            </div>

            {actionError && (
              <div className="px-6 py-2 bg-red-50 dark:bg-red-500/10 border-b border-red-200/40 dark:border-red-500/20 text-sm text-red-600 dark:text-red-400">
                {actionError}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-6 space-y-3">
              {messages.length === 0 && (
                <div className="text-center py-12">
                  <p className="text-sm text-gray-400 dark:text-gray-600">No messages yet</p>
                </div>
              )}
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.sender === 'agent' ? 'justify-end' : 'justify-start'}`}
                >
                  <div className={`max-w-[70%] ${msg.sender === 'agent' ? 'order-2' : ''}`}>
                    <div
                      className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                        msg.sender === 'agent'
                          ? 'rounded-tr-sm bg-brand-600 text-white'
                          : 'rounded-tl-sm bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-300'
                      }`}
                    >
                      {msg.content}
                    </div>
                    <p className={`text-xs text-gray-400 dark:text-gray-600 mt-1 ${msg.sender === 'agent' ? 'text-right' : ''}`}>
                      {new Date(msg.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>

            {canWrite ? (
              <form onSubmit={handleReply} className="px-6 py-4 border-t border-gray-200 dark:border-white/5 bg-white dark:bg-surface-dark-2 shrink-0">
                <div className="flex items-center gap-2 rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 px-4 py-2.5">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Type your reply..."
                    className="flex-1 bg-transparent text-sm text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!replyText.trim()}
                    className="p-2 text-brand-600 dark:text-brand-400 disabled:opacity-40 hover:text-brand-700 dark:hover:text-brand-300 transition-colors"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </form>
            ) : (
              <div className="px-6 py-4 border-t border-gray-200 dark:border-white/5 bg-gray-50/60 dark:bg-surface-dark-2 shrink-0 text-xs text-gray-400 dark:text-gray-500">
                Read-only role: replies and closing require support.write.
              </div>
            )}
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center">
            <div className="w-16 h-16 rounded-full bg-gray-100 dark:bg-white/5 flex items-center justify-center mb-4">
              <MessageCircle className="w-8 h-8 text-gray-300 dark:text-gray-600" />
            </div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-1">Select a conversation</h3>
            <p className="text-sm text-gray-400 dark:text-gray-600">Choose a conversation from the left to start chatting</p>
          </div>
        )}
      </div>

      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  );
}

// ============ SETTINGS MODAL ============

/**
 * Changes ONLY the signed-in operator's own Supabase Auth password.
 * There is no path here (or anywhere) to reset another operator's password.
 */
function SettingsModal({ onClose }: { onClose: () => void }) {
  const { user } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (newPassword !== confirmPassword) {
      setError('New passwords do not match');
      return;
    }
    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters');
      return;
    }
    if (!user?.email) {
      setError('No signed-in operator session found.');
      return;
    }

    setLoading(true);
    try {
      // Re-authenticate as the current user, then update the password.
      const { error: reauthError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (reauthError) {
        setError('Current password is incorrect');
        return;
      }
      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) {
        setError(updateError.message || 'Failed to change password');
        return;
      }

      setSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => {
        onClose();
        setSuccess(false);
      }, 2000);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/10 shadow-2xl p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-xl bg-brand-50 dark:bg-brand-950/40 flex items-center justify-center">
            <KeyRound className="w-5 h-5 text-brand-600 dark:text-brand-400" />
          </div>
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Change My Operator Password</h3>
        </div>

        {success && (
          <div className="mb-4 flex items-center gap-2 rounded-xl bg-green-50 dark:bg-green-500/10 border border-green-200/30 dark:border-green-500/20 px-4 py-3">
            <CheckCircle2 className="w-4 h-4 text-green-600 dark:text-green-400 shrink-0" />
            <span className="text-sm text-green-700 dark:text-green-400">Password changed successfully!</span>
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200/40 dark:border-red-500/20 px-4 py-3">
            <span className="text-sm text-red-600 dark:text-red-400">{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">Current Password</label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white focus:outline-none focus:border-brand-500 dark:focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 transition-all"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">New Password</label>
            <input
              type="password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white focus:outline-none focus:border-brand-500 dark:focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 transition-all"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">Confirm New Password</label>
            <input
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white focus:outline-none focus:border-brand-500 dark:focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 transition-all"
            />
          </div>
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-3 text-sm font-medium text-gray-700 dark:text-gray-200 bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-xl hover:border-brand-300 dark:hover:border-brand-600/50 transition-all"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 py-3 text-sm font-semibold text-white bg-gradient-to-r from-brand-600 to-brand-700 rounded-xl hover:from-brand-500 hover:to-brand-600 transition-all glow-purple disabled:opacity-50"
            >
              {loading ? 'Saving...' : 'Update Password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
