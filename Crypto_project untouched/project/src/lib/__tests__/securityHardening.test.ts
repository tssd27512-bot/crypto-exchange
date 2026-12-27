import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { resolveSupabaseConfig } from '../supabaseEnv';
import {
  createSupabaseRuntime,
  createUnconfiguredClient,
  SUPABASE_NOT_CONFIGURED_CODE,
} from '../supabase';
import {
  createInitialAuthState,
  reduceAuthState,
  resolveOperatorGate,
} from '../authState';
import {
  applyConversationRealtimeEvent,
  createChannelReconnectTracker,
  createConversationSyncController,
  mergeRealtimeMessage,
  reconcileOptimisticReply,
  shouldApplyThreadUpdate,
  type AdminChatMessage,
  type AdminConversation,
} from '../adminChatLogic';

const ROOT = process.cwd();

function collectFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist') {
        continue;
      }
      collectFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx|html|toml)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('B1 — Supabase env validation and fail-closed client initialization', () => {
  it('rejects missing, blank, and non-string env vars', () => {
    for (const [url, key] of [
      [undefined, undefined],
      ['', ''],
      ['   ', '   '],
      [null, 123],
      ['https://example.supabase.co', ''],
      ['', 'anon-key-value'],
    ] as const) {
      const cfg = resolveSupabaseConfig(url, key);
      expect(cfg.configured).toBe(false);
      expect(cfg.url).toBe('');
      expect(cfg.anonKey).toBe('');
      expect(cfg.error).toBeTruthy();
    }
  });

  it('rejects malformed URLs and invalid anon keys without echoing key text', () => {
    const secretLikeSample = 'bad key with spaces';
    const cases: Array<[unknown, unknown, string]> = [
      ['not-a-url', 'valid-key', 'VITE_SUPABASE_URL'],
      ['javascript:alert(1)', 'valid-key', 'VITE_SUPABASE_URL'],
      ['ftp://example.supabase.co', 'valid-key', 'VITE_SUPABASE_URL'],
      ['http://example.supabase.co', 'valid-key', 'VITE_SUPABASE_URL'],
      ['https://example.supabase.co/rest/v1', 'valid-key', 'VITE_SUPABASE_URL'],
      ['https://user:pass@example.supabase.co', 'valid-key', 'VITE_SUPABASE_URL'],
      ['https://example.supabase.co?foo=bar', 'valid-key', 'VITE_SUPABASE_URL'],
      ['https://example.supabase.co#hash', 'valid-key', 'VITE_SUPABASE_URL'],
      ['https://example.supabase.co', secretLikeSample, 'VITE_SUPABASE_ANON_KEY'],
      ['https://example.supabase.co', 'undefined', 'VITE_SUPABASE_ANON_KEY'],
      ['https://example.supabase.co', 'null', 'VITE_SUPABASE_ANON_KEY'],
    ];

    for (const [url, key, expectedField] of cases) {
      const cfg = resolveSupabaseConfig(url, key);
      expect(cfg.configured).toBe(false);
      expect(cfg.invalid).toContain(expectedField);
      expect(cfg.error).not.toContain(secretLikeSample);
    }
  });

  it('accepts valid HTTPS URLs and loopback HTTP dev URLs normalized to origin', () => {
    const prod = resolveSupabaseConfig('https://abcxyz.supabase.co///', 'sb_publishable_testkey');
    expect(prod).toEqual({
      configured: true,
      url: 'https://abcxyz.supabase.co',
      anonKey: 'sb_publishable_testkey',
      missing: [],
      invalid: [],
      error: null,
    });

    for (const devUrl of [' http://127.0.0.1:54321/ ', 'http://localhost:54321', 'http://[::1]:54321/']) {
      const local = resolveSupabaseConfig(devUrl, 'local-anon-jwt');
      expect(local.configured, devUrl).toBe(true);
      expect(local.anonKey).toBe('local-anon-jwt');
    }
  });

  it('never invokes createClient when config is missing or invalid', () => {
    const factory = vi.fn();
    const invalidCfg = resolveSupabaseConfig('not-a-url', 'valid-key');
    const rt = createSupabaseRuntime(invalidCfg, factory as never);
    expect(factory).not.toHaveBeenCalled();
    expect(rt.configured).toBe(false);
    expect(rt.error).toContain('VITE_SUPABASE_URL');
  });

  it('falls back safely if createClient throws unexpectedly', () => {
    const factory = vi.fn(() => {
      throw new Error('boom');
    });
    const validCfg = resolveSupabaseConfig('https://abcxyz.supabase.co', 'valid-key');
    const rt = createSupabaseRuntime(validCfg, factory as never);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(rt.configured).toBe(false);
    expect(rt.error).toContain('boom');
  });

  it('calls createClient once with normalized values when configured', () => {
    const fakeClient = { __fake: true } as unknown as SupabaseClient;
    const factory = vi.fn(() => fakeClient);
    const validCfg = resolveSupabaseConfig('https://abcxyz.supabase.co/', 'valid-key');
    const rt = createSupabaseRuntime(validCfg, factory as never);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith('https://abcxyz.supabase.co', 'valid-key', {
      realtime: { params: { eventsPerSecond: 10 } },
    });
    expect(rt.configured).toBe(true);
    expect(rt.client).toBe(fakeClient);
    expect(rt.error).toBeNull();
  });

  it('unconfigured client never reports authenticated success and surfaces explicit errors', async () => {
    const client = createUnconfiguredClient('missing env');
    const sessionRes = await client.auth.getSession();
    expect(sessionRes.data.session).toBeNull();
    expect(sessionRes.error).toMatchObject({ code: SUPABASE_NOT_CONFIGURED_CODE });

    const userRes = await client.auth.getUser();
    expect(userRes.data.user).toBeNull();
    expect(userRes.error).toMatchObject({ code: SUPABASE_NOT_CONFIGURED_CODE });

    const signInRes = await client.auth.signInWithPassword({
      email: 'a@b.com',
      password: 'password123',
    });
    expect(signInRes.data.session).toBeNull();
    expect(signInRes.error).toMatchObject({ code: SUPABASE_NOT_CONFIGURED_CODE });

    const rpcRes = await client.rpc('admin_list_support_conversations');
    expect(rpcRes.data).toBeNull();
    expect(rpcRes.error).toMatchObject({ code: SUPABASE_NOT_CONFIGURED_CODE });

    const queryRes = await client.from('chat_conversations').select('*');
    expect(queryRes.data).toBeNull();
    expect(queryRes.error).toMatchObject({ code: SUPABASE_NOT_CONFIGURED_CODE });

    const statusSpy = vi.fn();
    client.channel('test').subscribe(statusSpy);
    expect(statusSpy).toHaveBeenCalledWith('CHANNEL_ERROR');
  });
});

describe('B2 — legacy static-token admin auth cannot be used', () => {
  it('contains no legacy admin-chat Edge Function source directory', () => {
    expect(fs.existsSync(path.join(ROOT, 'supabase/functions/admin-chat'))).toBe(false);
  });

  it('contains no static admin-token auth or legacy password RPCs in runtime source', () => {
    const targets = [
      ...collectFiles(path.join(ROOT, 'src')),
      ...collectFiles(path.join(ROOT, 'server')),
      path.join(ROOT, 'index.html'),
      path.join(ROOT, 'vite.config.ts'),
      path.join(ROOT, 'supabase/config.toml'),
    ];
    const forbidden = [
      /ADMIN_CHAT_TOKEN/i,
      /X-Admin-Token/i,
      /functions\/v1\/admin-chat/i,
      /\bverify_password\b/,
      /\bupdate_admin_password\b/,
    ];

    for (const file of targets) {
      const text = fs.readFileSync(file, 'utf8');
      for (const pattern of forbidden) {
        expect(text, `${path.relative(ROOT, file)} matched ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it('routes AdminPanel and SupportChat strictly through approved Supabase RPCs', () => {
    const adminSrc = fs.readFileSync(path.join(ROOT, 'src/pages/AdminPanel.tsx'), 'utf8');
    expect(adminSrc).toContain("supabase.rpc('admin_list_support_conversations'");
    expect(adminSrc).toContain("supabase.rpc('admin_get_support_conversation'");
    expect(adminSrc).toContain("supabase.rpc('admin_support_reply'");
    expect(adminSrc).toContain("supabase.rpc('admin_support_set_status'");
    expect(adminSrc).not.toMatch(/localStorage|sessionStorage|fetch\(/);

    const chatSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/dashboard/SupportChat.tsx'),
      'utf8',
    );
    expect(chatSrc).toContain("supabase.rpc('start_support_conversation')");
    expect(chatSrc).toContain("supabase.rpc('post_support_message'");
    expect(chatSrc).toContain('mergeRealtimeMessage(');
    expect(chatSrc).toContain('createChannelReconnectTracker(');
    expect(chatSrc).not.toMatch(/localStorage|sessionStorage|fetch\(/);

    const apiSrc = fs.readFileSync(path.join(ROOT, 'src/lib/api.ts'), 'utf8');
    expect(apiSrc).toContain("s === 'CLOSED'");

    const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkgJson.engines?.node).toBe('^22.12.0 || ^24.0.0 || >=26.0.0');
  });
});

describe('B3 — event-driven AdminPanel sync avoids excessive audit-log volume', () => {
  const baseConv: AdminConversation = {
    id: 'c-1',
    visitor_id: 'auth:u-1',
    visitor_name: 'Alice',
    status: 'open',
    created_at: '2026-10-05T10:00:00Z',
    updated_at: '2026-10-05T10:00:00Z',
  };

  it('removes 5-second setInterval polling and subscribes to both chat tables with cleanup', () => {
    const adminSrc = fs.readFileSync(path.join(ROOT, 'src/pages/AdminPanel.tsx'), 'utf8');
    expect(adminSrc).not.toMatch(/setInterval\s*\(/);
    expect(adminSrc).toContain("table: 'chat_conversations'");
    expect(adminSrc).toContain("table: 'chat_messages'");
    expect(adminSrc).toContain('supabase.removeChannel(channel)');
    expect(adminSrc).toContain('aria-label="Refresh conversations"');
  });

  it('preserves server-side audit logging for replies and status changes in SQL migration', () => {
    const commsMigration = fs.readFileSync(
      path.join(ROOT, 'supabase/migrations/20261005100160_exchange_admin_comms.sql'),
      'utf8',
    );
    expect(commsMigration).toContain("'admin.support.replied'");
    expect(commsMigration).toContain("'admin.support.status_changed'");
  });

  it('applies chat_conversations Realtime INSERT/UPDATE/DELETE events without RPC refetch', () => {
    const inserted = applyConversationRealtimeEvent([baseConv], {
      eventType: 'INSERT',
      new: {
        id: 'c-2',
        visitor_id: 'auth:u-2',
        visitor_name: 'Bob',
        status: 'open',
        created_at: '2026-10-05T10:05:00Z',
        updated_at: '2026-10-05T10:05:00Z',
      },
    });
    expect(inserted.map((c) => c.id)).toEqual(['c-2', 'c-1']);

    const updated = applyConversationRealtimeEvent(inserted, {
      eventType: 'UPDATE',
      new: {
        ...baseConv,
        status: 'closed',
        updated_at: '2026-10-05T10:10:00Z',
      },
    });
    expect(updated.map((c) => `${c.id}:${c.status}`)).toEqual(['c-1:closed', 'c-2:open']);

    const deleted = applyConversationRealtimeEvent(updated, {
      eventType: 'DELETE',
      old: { id: 'c-2' },
    });
    expect(deleted.map((c) => c.id)).toEqual(['c-1']);

    const unchanged = applyConversationRealtimeEvent(deleted, {
      eventType: 'INSERT',
      new: { id: 'bad' },
    });
    expect(unchanged).toEqual(deleted);
  });

  it('deduplicates messages, replaces optimistic temp entries, and ignores other threads', () => {
    const tempMsg: AdminChatMessage = {
      id: 'temp_1',
      conversation_id: 'c-1',
      sender: 'agent',
      content: 'Hello!',
      created_at: '2026-10-05T10:01:00Z',
    };
    const confirmedMsg: AdminChatMessage = {
      id: 'm-1',
      conversation_id: 'c-1',
      sender: 'agent',
      content: 'Hello!',
      created_at: '2026-10-05T10:01:01Z',
    };

    const replaced = mergeRealtimeMessage([tempMsg], 'c-1', confirmedMsg);
    expect(replaced).toEqual([confirmedMsg]);

    const deduped = mergeRealtimeMessage(replaced, 'c-1', confirmedMsg);
    expect(deduped).toHaveLength(1);

    const ignored = mergeRealtimeMessage(deduped, 'c-1', {
      ...confirmedMsg,
      id: 'm-other',
      conversation_id: 'c-999',
    });
    expect(ignored).toHaveLength(1);
  });

  it('fetches once on start, coalesces concurrent refreshes, and refreshes once on reconnect', async () => {
    vi.useFakeTimers();
    try {
      let resolvePending: (() => void) | null = null;
      const fetchList = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvePending = resolve;
          }),
      );
      const statusChanges: string[] = [];
      const controller = createConversationSyncController({
        fetchList,
        onStatusChange: (s) => statusChanges.push(s),
      });

      const startPromise = controller.start();
      // Rapid concurrent refresh calls coalesce into the single in-flight request
      const r1 = controller.refresh();
      const r2 = controller.refresh();
      expect(fetchList).toHaveBeenCalledTimes(1);
      resolvePending!();
      await Promise.all([startPromise, r1, r2]);

      // Initial SUBSCRIBED must not trigger a duplicate audited list call
      controller.handleChannelStatus('SUBSCRIBED');
      expect(controller.isLive()).toBe(true);
      expect(fetchList).toHaveBeenCalledTimes(1);

      // Even after 60 simulated seconds idle, zero polling calls occur
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchList).toHaveBeenCalledTimes(1);

      // Disconnect then reconnect triggers exactly one catch-up fetch
      controller.handleChannelStatus('CHANNEL_ERROR');
      expect(controller.isLive()).toBe(false);
      controller.handleChannelStatus('SUBSCRIBED');
      expect(fetchList).toHaveBeenCalledTimes(2);
      resolvePending!();
      await Promise.resolve();

      // After stop(), refreshes and status callbacks are ignored
      controller.stop();
      await controller.refresh();
      controller.handleChannelStatus('SUBSCRIBED');
      expect(fetchList).toHaveBeenCalledTimes(2);
      expect(statusChanges).toEqual(['live', 'unavailable', 'live']);
    } finally {
      vi.useRealTimers();
    }
  });
});

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeSession(userId = 'user-1'): Session {
  return {
    access_token: 'test-access-token',
    refresh_token: 'test-refresh-token',
    expires_in: 3600,
    token_type: 'bearer',
    user: {
      id: userId,
      app_metadata: {},
      user_metadata: {},
      aud: 'authenticated',
      created_at: '2026-10-05T10:00:00Z',
    },
  } as Session;
}

describe('B1 regression — transient unavailable recovery and race safety', () => {
  it('recovers protected operator access when SIGNED_IN follows a temporary getSession failure', () => {
    const initial = createInitialAuthState();
    expect(
      resolveOperatorGate({
        loading: initial.loading,
        backendConfigured: true,
        unavailable: initial.unavailable,
        session: initial.session,
      }),
    ).toBe('loading');

    // 1. Temporary getSession() failure puts auth into fail-closed unavailable state.
    const failed = reduceAuthState(initial, {
      type: 'getSessionResult',
      backendConfigured: true,
      configError: null,
      session: null,
      errorMessage: 'Network timeout',
      authEventAlreadyReceived: false,
    });
    expect(failed.session).toBeNull();
    expect(failed.loading).toBe(false);
    expect(failed.unavailable).toBe('Network timeout');
    expect(
      resolveOperatorGate({
        loading: failed.loading,
        backendConfigured: true,
        unavailable: failed.unavailable,
        session: failed.session,
      }),
    ).toBe('unavailable');

    // 2. Null-session INITIAL_SESSION must NOT silently clear the transient failure.
    const afterNullEvent = reduceAuthState(failed, {
      type: 'authStateChange',
      backendConfigured: true,
      configError: null,
      event: 'INITIAL_SESSION',
      session: null,
    });
    expect(afterNullEvent.session).toBeNull();
    expect(afterNullEvent.unavailable).toBe('Network timeout');
    expect(
      resolveOperatorGate({
        loading: afterNullEvent.loading,
        backendConfigured: true,
        unavailable: afterNullEvent.unavailable,
        session: afterNullEvent.session,
      }),
    ).toBe('unavailable');

    // 3. Subsequent valid SIGNED_IN clears unavailable and unlocks operator check without reload.
    const validSession = makeFakeSession('op-1');
    const recovered = reduceAuthState(afterNullEvent, {
      type: 'authStateChange',
      backendConfigured: true,
      configError: null,
      event: 'SIGNED_IN',
      session: validSession,
    });
    expect(recovered.session).toBe(validSession);
    expect(recovered.loading).toBe(false);
    expect(recovered.unavailable).toBeNull();
    expect(
      resolveOperatorGate({
        loading: recovered.loading,
        backendConfigured: true,
        unavailable: recovered.unavailable,
        session: recovered.session,
      }),
    ).toBe('check-operator');
  });

  it('prevents a slow initial getSession failure from overwriting a newer SIGNED_IN event', () => {
    const validSession = makeFakeSession('op-2');
    const afterSignIn = reduceAuthState(createInitialAuthState(), {
      type: 'authStateChange',
      backendConfigured: true,
      configError: null,
      event: 'SIGNED_IN',
      session: validSession,
    });

    const afterLateGetSessionError = reduceAuthState(afterSignIn, {
      type: 'getSessionResult',
      backendConfigured: true,
      configError: null,
      session: null,
      errorMessage: 'Late transient failure',
      authEventAlreadyReceived: true,
    });

    expect(afterLateGetSessionError.session).toBe(validSession);
    expect(afterLateGetSessionError.unavailable).toBeNull();
    expect(afterLateGetSessionError.loading).toBe(false);
  });

  it('never clears unavailable when Supabase configuration is missing or invalid', () => {
    const configError = 'Missing VITE_SUPABASE_URL';
    const unconfigured = reduceAuthState(createInitialAuthState(), {
      type: 'unconfigured',
      message: configError,
    });
    expect(unconfigured.unavailable).toBe(configError);

    const attemptedSignIn = reduceAuthState(unconfigured, {
      type: 'authStateChange',
      backendConfigured: false,
      configError,
      event: 'SIGNED_IN',
      session: makeFakeSession('forged-or-stale'),
    });
    expect(attemptedSignIn.session).toBeNull();
    expect(attemptedSignIn.loading).toBe(false);
    expect(attemptedSignIn.unavailable).toBe(configError);
    expect(
      resolveOperatorGate({
        loading: attemptedSignIn.loading,
        backendConfigured: false,
        unavailable: attemptedSignIn.unavailable,
        session: attemptedSignIn.session,
      }),
    ).toBe('unavailable');
  });
});

describe('B3 regression — initial Realtime failure recovery and cross-thread race guards', () => {
  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'] as const)(
    'triggers exactly one catch-up refresh when %s occurs before initial SUBSCRIBED',
    async (failureStatus) => {
      const fetchList = vi.fn().mockResolvedValue(undefined);
      const statusChanges: string[] = [];
      const controller = createConversationSyncController({
        fetchList,
        onStatusChange: (s) => statusChanges.push(s),
      });

      await controller.start();
      expect(fetchList).toHaveBeenCalledTimes(1);

      controller.handleChannelStatus(failureStatus);
      expect(controller.isLive()).toBe(false);
      expect(fetchList).toHaveBeenCalledTimes(1);

      controller.handleChannelStatus('SUBSCRIBED');
      expect(controller.isLive()).toBe(true);
      expect(fetchList).toHaveBeenCalledTimes(2);
      expect(statusChanges).toEqual(['unavailable', 'live']);

      // Subsequent healthy status without failure does not refetch again.
      controller.handleChannelStatus('SUBSCRIBED');
      expect(fetchList).toHaveBeenCalledTimes(2);
    },
  );

  it('coalesces repeated failures before recovery into exactly one catch-up refresh and recovers after rejected fetch', async () => {
    const first = createDeferred<void>();
    const second = createDeferred<void>();
    let callCount = 0;
    const fetchList = vi.fn(() => {
      callCount += 1;
      return callCount === 1 ? first.promise : second.promise;
    });

    const controller = createConversationSyncController({ fetchList });
    const startPromise = controller.start();
    const concurrentRefresh = controller.refresh();
    expect(fetchList).toHaveBeenCalledTimes(1);

    first.reject(new Error('temporary RPC failure'));
    await expect(startPromise).rejects.toThrow('temporary RPC failure');
    await expect(concurrentRefresh).rejects.toThrow('temporary RPC failure');

    controller.handleChannelStatus('CHANNEL_ERROR');
    controller.handleChannelStatus('TIMED_OUT');
    controller.handleChannelStatus('CLOSED');
    expect(fetchList).toHaveBeenCalledTimes(1);

    controller.handleChannelStatus('SUBSCRIBED');
    expect(fetchList).toHaveBeenCalledTimes(2);
    second.resolve();
    await Promise.resolve();
  });

  it('thread reconnect tracker triggers catch-up on CHANNEL_ERROR -> SUBSCRIBED and ignores callbacks after stop', () => {
    const onReconnect = vi.fn();
    const onStatusChange = vi.fn();
    const tracker = createChannelReconnectTracker({ onReconnect, onStatusChange });

    tracker.handleStatus('CHANNEL_ERROR');
    expect(onReconnect).not.toHaveBeenCalled();
    expect(tracker.isLive()).toBe(false);

    tracker.handleStatus('SUBSCRIBED');
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(tracker.isLive()).toBe(true);

    tracker.stop();
    tracker.handleStatus('CLOSED');
    tracker.handleStatus('SUBSCRIBED');
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onStatusChange).toHaveBeenCalledTimes(2);
  });

  it('prevents a late conversation A fetch from overwriting conversation B after switching threads', async () => {
    const deferredA = createDeferred<AdminChatMessage[]>();
    const deferredB = createDeferred<AdminChatMessage[]>();

    const msgA: AdminChatMessage = {
      id: 'm-a1',
      conversation_id: 'conv-a',
      sender: 'visitor',
      content: 'Message from A',
      created_at: '2026-10-05T10:00:00Z',
    };
    const msgB: AdminChatMessage = {
      id: 'm-b1',
      conversation_id: 'conv-b',
      sender: 'visitor',
      content: 'Message from B',
      created_at: '2026-10-05T10:01:00Z',
    };

    let activeConversationId: string | null = 'conv-a';
    let displayedMessages: AdminChatMessage[] = [];
    const isMounted = true;

    const loadThread = async (targetConvId: string, promise: Promise<AdminChatMessage[]>) => {
      const result = await promise;
      if (shouldApplyThreadUpdate(targetConvId, activeConversationId, isMounted)) {
        displayedMessages = result;
      }
    };

    // Load A, switch to B, load B, resolve B first, then resolve A late.
    const taskA = loadThread('conv-a', deferredA.promise);
    activeConversationId = 'conv-b';
    displayedMessages = [];
    const taskB = loadThread('conv-b', deferredB.promise);

    deferredB.resolve([msgB]);
    await taskB;
    expect(displayedMessages).toEqual([msgB]);

    deferredA.resolve([msgA]);
    await taskA;
    expect(displayedMessages).toEqual([msgB]);
  });

  it('completes a pending reply RPC for conversation A without discarding it while leaving conversation B untouched', async () => {
    const replyRpcA = createDeferred<{ message_id: string }>();
    const submitReply = vi.fn(() => replyRpcA.promise);

    const msgB: AdminChatMessage = {
      id: 'm-b1',
      conversation_id: 'conv-b',
      sender: 'visitor',
      content: 'Thread B message',
      created_at: '2026-10-05T10:02:00Z',
    };

    let activeConversationId: string | null = 'conv-a';
    let displayedMessages: AdminChatMessage[] = [
      {
        id: 'temp_a1',
        conversation_id: 'conv-a',
        sender: 'agent',
        content: 'Pending reply for A',
        created_at: '2026-10-05T10:01:00Z',
      },
    ];

    const sendReply = async (targetConvId: string, tempId: string) => {
      const serverResult = await submitReply();
      displayedMessages = reconcileOptimisticReply(
        displayedMessages,
        tempId,
        serverResult.message_id,
        targetConvId,
        activeConversationId,
      );
      return serverResult.message_id;
    };

    const replyTaskA = sendReply('conv-a', 'temp_a1');

    // Operator switches to thread B before reply A resolves.
    activeConversationId = 'conv-b';
    displayedMessages = [msgB];

    replyRpcA.resolve({ message_id: 'm-a-confirmed' });
    const returnedId = await replyTaskA;

    expect(submitReply).toHaveBeenCalledTimes(1);
    expect(returnedId).toBe('m-a-confirmed');
    expect(displayedMessages).toEqual([msgB]);
  });

  it('reconciles optimistic reply ids in place on the active thread and deduplicates Realtime arrivals', () => {
    const tempMsg: AdminChatMessage = {
      id: 'temp_1',
      conversation_id: 'conv-a',
      sender: 'agent',
      content: 'On it',
      created_at: '2026-10-05T10:01:00Z',
    };

    const replaced = reconcileOptimisticReply([tempMsg], 'temp_1', 'm-srv-1', 'conv-a', 'conv-a');
    expect(replaced).toEqual([{ ...tempMsg, id: 'm-srv-1' }]);

    const realtimeConfirmed: AdminChatMessage = {
      ...tempMsg,
      id: 'm-srv-1',
    };
    const deduped = reconcileOptimisticReply(
      [tempMsg, realtimeConfirmed],
      'temp_1',
      'm-srv-1',
      'conv-a',
      'conv-a',
    );
    expect(deduped).toEqual([realtimeConfirmed]);
  });
});
