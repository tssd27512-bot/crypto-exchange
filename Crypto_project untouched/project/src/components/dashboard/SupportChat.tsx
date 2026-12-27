/**
 * Authenticated customer support chat (admin-chat hardening).
 *
 * Support conversations belong to the signed-in user: identity is always
 * `auth.uid()` taken from the session JWT by the database RPCs — never a
 * client-generated visitor id. Opening the widget calls
 * `start_support_conversation()` (find-or-create own open conversation,
 * server-side welcome message) and sends go through
 * `post_support_message()` (ownership-checked, sender forced to 'visitor').
 * Reads use the chat tables directly, which RLS scopes to the owner; other
 * customers' conversations are invisible here and over Realtime.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { MessageCircle, X, Send, User } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { backendConfigured } from '@/lib/api';

import {
  createChannelReconnectTracker,
  mergeRealtimeMessage,
  type AdminChatMessage,
} from '@/lib/adminChatLogic';

type ChatMessage = AdminChatMessage;

type StartResult = { conversation_id: string; created: boolean };

export default function SupportChat() {
  const { session } = useAuth();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agentOnline] = useState(true);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const activeConvIdRef = useRef<string | null>(null);

  activeConvIdRef.current = conversationId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const loadThreadMessages = useCallback(async (targetConvId: string) => {
    if (!backendConfigured) return;
    try {
      const { data: msgs, error: msgsError } = await supabase
        .from('chat_messages')
        .select('*')
        .eq('conversation_id', targetConvId)
        .order('created_at', { ascending: true });
      if (!mountedRef.current || activeConvIdRef.current !== targetConvId) return;
      if (msgsError) {
        setError('Messages could not be loaded.');
      } else if (msgs) {
        setMessages(msgs as ChatMessage[]);
      }
    } catch {
      if (mountedRef.current && activeConvIdRef.current === targetConvId) {
        setError('Messages could not be loaded.');
      }
    }
  }, []);

  // Clear local chat state when the session ends so nothing lingers across accounts.
  useEffect(() => {
    if (!session) {
      activeConvIdRef.current = null;
      setConversationId(null);
      setMessages([]);
      setInput('');
      setError(null);
      setOpen(false);
    }
  }, [session]);

  // Load or create the signed-in user's conversation when chat opens.
  useEffect(() => {
    if (!open || conversationId || !session || !backendConfigured) return;

    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const { data, error: startError } = await supabase.rpc('start_support_conversation');
        if (cancelled) return;
        if (startError || !data) {
          setError(
            startError
              ? 'Support chat is not available yet. Please try again later.'
              : 'Support chat could not be started.',
          );
          return;
        }
        const result = data as StartResult;
        const convId = result.conversation_id;
        activeConvIdRef.current = convId;
        setConversationId(convId);

        const { data: msgs, error: msgsError } = await supabase
          .from('chat_messages')
          .select('*')
          .eq('conversation_id', convId)
          .order('created_at', { ascending: true });
        if (cancelled || activeConvIdRef.current !== convId) return;
        if (msgsError) {
          setError('Messages could not be loaded.');
        } else if (msgs) {
          setMessages(msgs as ChatMessage[]);
        }
      } catch {
        if (!cancelled) setError('Support chat is not available yet. Please try again later.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, conversationId, session]);

  // Subscribe to new messages via realtime (RLS-scoped to this owner) with reconnect catch-up.
  useEffect(() => {
    if (!conversationId || !backendConfigured) return;
    const subscribedConvId = conversationId;
    const tracker = createChannelReconnectTracker({
      onReconnect: () => {
        if (mountedRef.current && activeConvIdRef.current === subscribedConvId) {
          void loadThreadMessages(subscribedConvId);
        }
      },
    });

    const channel = supabase
      .channel(`chat:${subscribedConvId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chat_messages',
          filter: `conversation_id=eq.${subscribedConvId}`,
        },
        (payload) => {
          if (!mountedRef.current || activeConvIdRef.current !== subscribedConvId) return;
          setMessages((prev) => mergeRealtimeMessage(prev, subscribedConvId, payload.new));
        },
      )
      .subscribe((status: string) => {
        tracker.handleStatus(status);
      });

    return () => {
      tracker.stop();
      void supabase.removeChannel(channel);
    };
  }, [conversationId, loadThreadMessages]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetConvId = conversationId;
    if (!input.trim() || !targetConvId || !backendConfigured) return;

    const content = input.trim();
    setInput('');
    setError(null);

    // Optimistic: add message immediately; replaced when Realtime confirms or rolled back on error.
    const tempId = `temp_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        conversation_id: targetConvId,
        sender: 'visitor',
        content,
        created_at: new Date().toISOString(),
      },
    ]);

    try {
      const { error: sendError } = await supabase.rpc('post_support_message', {
        p_conversation_id: targetConvId,
        p_content: content,
      });
      if (sendError && mountedRef.current && activeConvIdRef.current === targetConvId) {
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
        setError('Your message could not be sent. Please try again.');
      }
    } catch {
      if (mountedRef.current && activeConvIdRef.current === targetConvId) {
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
        setError('Your message could not be sent. Please try again.');
      }
    }
  };

  // Support chat is bound to the signed-in account; signed-out visitors use
  // the FAQ page instead (unauthenticated visitor chat was retired).
  if (!session) return null;

  return (
    <>
      {/* Floating button */}
      <button
        onClick={() => setOpen(!open)}
        className="fixed bottom-6 right-6 z-50 w-14 h-14 rounded-full bg-gradient-to-br from-brand-600 to-brand-700 flex items-center justify-center glow-purple-strong hover:scale-110 transition-transform shadow-xl"
        aria-label="Live support chat"
      >
        {open ? <X className="w-6 h-6 text-white" /> : <MessageCircle className="w-6 h-6 text-white" />}
      </button>

      {/* Chat panel */}
      {open && (
        <div className="fixed bottom-24 right-6 z-50 w-80 max-w-[calc(100vw-3rem)] rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/10 shadow-2xl card-glow overflow-hidden flex flex-col" style={{ maxHeight: '70vh' }}>
          {/* Header */}
          <div className="flex items-center gap-3 px-4 py-3.5 bg-gradient-to-r from-brand-600 to-brand-700 shrink-0">
            <div className="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
              <User className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="text-sm font-semibold text-white">Live Support — Chat with a real person</div>
              <div className="text-xs text-brand-100 flex items-center gap-1.5 mt-0.5">
                <span className={`w-2 h-2 rounded-full ${agentOnline ? 'bg-green-400' : 'bg-gray-400'}`} />
                {agentOnline ? 'Agent online' : 'Agent offline'}
              </div>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-2 scrollbar-hide min-h-[200px]">
            {loading && (
              <div className="flex items-center justify-center py-8">
                <div className="w-6 h-6 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
              </div>
            )}
            {!loading && messages.length === 0 && !error && (
              <p className="text-xs text-gray-400 dark:text-gray-600 text-center py-4">
                Start typing to chat with a support agent.
              </p>
            )}
            {error && (
              <p className="text-xs text-red-500 dark:text-red-400 text-center py-4">{error}</p>
            )}
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.sender === 'visitor' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                    msg.sender === 'visitor'
                      ? 'rounded-tr-sm bg-brand-600 text-white'
                      : 'rounded-tl-sm bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-300'
                  }`}
                >
                  {msg.content}
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          <form onSubmit={handleSend} className="px-4 pb-4 shrink-0">
            <div className="flex items-center gap-2 rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 px-3 py-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Type a message..."
                disabled={!conversationId || !backendConfigured}
                className="flex-1 bg-transparent text-sm text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!input.trim() || !conversationId || !backendConfigured}
                className="p-1.5 text-brand-600 dark:text-brand-400 disabled:opacity-40 hover:text-brand-700 dark:hover:text-brand-300 transition-colors"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
