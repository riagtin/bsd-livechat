// SPDX-License-Identifier: AGPL-3.0-only
import {
  ChatMessage,
  ChatMode,
  InitSessionResponse,
  RelayState,
  SSEAgentReadEvent,
  SSEAiTypingEvent,
  SSEOfflineModeEvent,
  SSESessionModeEvent,
} from '@bintangstudiodigital/livechat-sdk';
import { getWidgetStrings, WidgetStrings } from './i18n.js';
import { playNotificationSound } from './sound.js';
import { WIDGET_CSS } from './styles.js';
import { WidgetOptions } from './types.js';

export class BsdLiveChatWidget {
  private options: Required<WidgetOptions>;
  private strings: WidgetStrings;
  private hostEl: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;

  private sessionId: string = '';
  private sessionToken: string = '';
  private clientId: string = '';
  private eventSource: EventSource | null = null;
  private messages: ChatMessage[] = [];
  private isOpen: boolean = false;
  private unreadCount: number = 0;
  private isConnecting: boolean = false;
  private currentTheme: 'dark' | 'light' = 'dark';

  // AI & Mode Offline state
  private aiEnabled: boolean = false;
  private assistantName: string = '';
  private chatMode: ChatMode = 'human';
  private relayState: RelayState = 'idle';
  private isAiTyping: boolean = false;
  private isOfflineMode: boolean = false;
  private awayMessage: string = '';
  private offlineSubmitted: boolean = false;
  private offlineSubmitting: boolean = false;
  private offlineErrorText: string = '';
  private lastSyncAt: number = 0;
  private hasInitialRender: boolean = false;

  constructor(options: WidgetOptions) {
    this.strings = getWidgetStrings(options.lang || 'id');
    this.options = {
      gatewayUrl: options.gatewayUrl.replace(/\/+$/, ''),
      channelId: options.channelId || 'default',
      businessName: options.businessName || 'Bintang Studio Support',
      welcomeMessage: options.welcomeMessage || this.strings.defaultWelcome,
      theme: options.theme || 'auto',
      logoUrl: options.logoUrl || '',
      position: options.position || 'bottom-right',
      lang: options.lang || 'id',
      autoOpenDelayMs: options.autoOpenDelayMs || 0,
      soundEnabled: options.soundEnabled ?? true,
    };
    this.assistantName = this.strings.assistantDefaultName;
    this.awayMessage = this.strings.defaultAway;
    this.currentTheme = this.resolveInitialTheme();
  }

  private resolveInitialTheme(): 'dark' | 'light' {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('bsd_chat_theme');
      if (saved === 'dark' || saved === 'light') return saved;
      if (this.options.theme === 'light') return 'light';
      if (this.options.theme === 'dark') return 'dark';
      if (document.documentElement.classList.contains('dark')) return 'dark';
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    }
    return this.options.theme === 'light' ? 'light' : 'dark';
  }

  private toggleTheme(): void {
    this.currentTheme = this.currentTheme === 'dark' ? 'light' : 'dark';
    if (typeof window !== 'undefined') {
      localStorage.setItem('bsd_chat_theme', this.currentTheme);
    }
    const container = this.shadow?.querySelector('.bsd-chat-container');
    if (container) {
      if (this.currentTheme === 'light') {
        container.classList.add('theme-light');
      } else {
        container.classList.remove('theme-light');
      }
    }
    this.updateThemeButton();
  }

  private updateThemeButton(): void {
    const btn = this.shadow?.querySelector('.bsd-theme-toggle') as HTMLButtonElement | null;
    if (!btn) return;
    if (this.currentTheme === 'dark') {
      btn.title = this.strings.themeToLight;
      btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`;
    } else {
      btn.title = this.strings.themeToDark;
      btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
    }
  }

  private getHeaderStatusText(): string {
    if (this.isOfflineMode || this.relayState === 'offline') {
      return this.strings.statusOffline;
    }
    if (this.aiEnabled && this.chatMode === 'ai') {
      return this.strings.statusAssistantActive;
    }
    return this.strings.statusConnectedWa;
  }

  private updateHeaderStatus(): void {
    const statusText = this.getHeaderStatusText();
    const pEl = this.shadow?.querySelector('.bsd-header-info p');
    if (pEl && pEl.textContent !== statusText) {
      pEl.textContent = statusText;
    }
    const dotEl = this.shadow?.querySelector('.bsd-avatar-online') as HTMLElement | null;
    if (dotEl && dotEl.title !== statusText) {
      dotEl.title = statusText;
    }
  }

  /**
   * Mount widget into DOM and initialize session
   */
  async mount(): Promise<void> {
    if (typeof window === 'undefined') return;
    if (document.getElementById('bsd-livechat-root')) return;

    this.hostEl = document.createElement('div');
    this.hostEl.id = 'bsd-livechat-root';
    this.hostEl.dataset.widgetVersion = '2.1.2';
    this.hostEl.style.pointerEvents = 'none';
    document.body.appendChild(this.hostEl);

    this.shadow = this.hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = WIDGET_CSS;
    this.shadow.appendChild(styleEl);

    this.renderSkeleton();
    this.initClientIds();
    await this.initSession();

    if (this.options.autoOpenDelayMs > 0) {
      setTimeout(() => this.setOpen(true), this.options.autoOpenDelayMs);
    }

    // Fallback sync only when SSE is not actively open (zero polling while SSE is healthy)
    setInterval(() => {
      if (!this.isOpen) return;
      const sseOpen =
        typeof EventSource !== 'undefined' &&
        this.eventSource?.readyState === EventSource.OPEN;
      if (!sseOpen) {
        this.syncMessages();
      }
    }, 15000);
  }

  private initClientIds(): void {
    let cid = localStorage.getItem('bsd_chat_client_id');
    if (!cid) {
      cid = `cid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('bsd_chat_client_id', cid);
    }
    this.clientId = cid;
    const channelKey = this.options.channelId || 'default';
    this.sessionId = localStorage.getItem(`bsd_chat_session_${channelKey}`) || '';
    this.sessionToken = localStorage.getItem(`bsd_chat_token_${channelKey}`) || '';
  }

  private applySessionMetadata(data: InitSessionResponse): void {
    if (typeof data.ai_enabled === 'boolean') {
      this.aiEnabled = data.ai_enabled;
    }
    if (data.assistant_name) {
      this.assistantName = data.assistant_name;
    }
    if (data.chat_mode) {
      this.chatMode = data.chat_mode;
    }
    if (data.relay_state) {
      this.relayState = data.relay_state;
      if (data.relay_state === 'offline') {
        this.isOfflineMode = true;
      }
    }
    if (data.away_message) {
      this.awayMessage = data.away_message;
    }
    this.updateHeaderStatus();
  }

  private async initSession(): Promise<void> {
    if (this.isConnecting) return;
    this.isConnecting = true;

    try {
      const payload = {
        channel_id: this.options.channelId,
        client_id: this.clientId,
        existing_session_id: this.sessionId || undefined,
        page_url: window.location.href,
        referrer: document.referrer || undefined,
        user_agent: navigator.userAgent,
      };

      const res = await fetch(`${this.options.gatewayUrl}/api/v1/client/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        if (res.status === 403) {
          const container = this.shadow?.querySelector('.bsd-chat-container');
          if (container) (container as HTMLElement).style.display = 'none';
        }
        throw new Error(`HTTP ${res.status}`);
      }

      const data: InitSessionResponse = await res.json();
      this.sessionId = data.session_id;
      const channelKey = this.options.channelId || 'default';
      localStorage.setItem(`bsd_chat_session_${channelKey}`, this.sessionId);
      if (data.session_token) {
        this.sessionToken = data.session_token;
        localStorage.setItem(`bsd_chat_token_${channelKey}`, this.sessionToken);
      }

      if (data.business_name) {
        this.options.businessName = data.business_name;
        const headerInfoEl = this.shadow?.querySelector('.bsd-header-info');
        if (headerInfoEl) {
          const isBsd = data.business_name.includes('Bintang Studio');
          if (isBsd) {
            const brandTitle = headerInfoEl.querySelector('.bsd-brand-title');
            if (!brandTitle) {
              const h4 = headerInfoEl.querySelector('h4');
              if (h4) {
                h4.outerHTML = `<div class="bsd-brand-title"><span class="bsd-brand-bintang">Bintang</span><span class="bsd-brand-studio">Studio</span> <span class="bsd-brand-support">Support</span></div>`;
              }
            }
          } else {
            const h4 = headerInfoEl.querySelector('h4');
            if (h4) {
              h4.textContent = data.business_name;
            } else {
              const brandTitle = headerInfoEl.querySelector('.bsd-brand-title');
              if (brandTitle) {
                brandTitle.outerHTML = `<h4>${this.escapeHtml(data.business_name)}</h4>`;
              }
            }
          }
        }
      }

      this.applySessionMetadata(data);

      if (data.welcome_message) {
        this.options.welcomeMessage = data.welcome_message;
      }

      if (data.history && data.history.length > 0) {
        this.messages = data.history;
      }

      this.renderMessages({ forceScrollBottom: true });
      this.connectSSE();
    } catch (err) {
      console.warn('[BsdLiveChat] Failed to connect to chat gateway:', err);
    } finally {
      this.isConnecting = false;
    }
  }

  private connectSSE(): void {
    if (!this.sessionId) return;
    if (this.eventSource) {
      this.eventSource.close();
    }

    const tokenParam = this.sessionToken ? `&token=${encodeURIComponent(this.sessionToken)}` : '';
    const sseUrl = `${this.options.gatewayUrl}/api/v1/client/stream?session_id=${encodeURIComponent(
      this.sessionId
    )}${tokenParam}`;

    this.eventSource = new EventSource(sseUrl);

    const onMessageHandler = (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data) as { message?: ChatMessage } & Partial<ChatMessage>;
        const msg: ChatMessage | undefined = payload.message || (payload as ChatMessage);
        if (msg && msg.text && (msg.sender === 'agent' || msg.sender === 'ai' || msg.sender === 'system')) {
          this.isAiTyping = false;
          this.handleIncomingMessage(msg);
        }
      } catch (err) {
        console.error('[BsdLiveChat] SSE message parse error:', err);
      }
    };

    this.eventSource.addEventListener('message', onMessageHandler);
    this.eventSource.onmessage = onMessageHandler;

    this.eventSource.addEventListener('agent_read', (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data) as SSEAgentReadEvent;
        if (payload.message_ids && payload.message_ids.length > 0) {
          this.handleAgentReadReceipt(payload.message_ids);
        }
      } catch (err) {
        console.error('[BsdLiveChat] SSE agent_read parse error:', err);
      }
    });

    this.eventSource.addEventListener('ai_typing', (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data) as SSEAiTypingEvent;
        this.isAiTyping = Boolean(payload.typing);
        if (payload.assistant_name) {
          this.assistantName = payload.assistant_name;
        }
        this.renderMessages({ forceScrollBottom: false });
      } catch {
        // Ignore parse error
      }
    });

    this.eventSource.addEventListener('session_mode', (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data) as SSESessionModeEvent;
        this.chatMode = payload.chat_mode;
        this.relayState = payload.relay_state;
        if (payload.relay_state === 'offline') {
          this.isOfflineMode = true;
        }
        this.updateHeaderStatus();
      } catch {
        // Ignore parse error
      }
    });

    this.eventSource.addEventListener('offline_mode', (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data) as SSEOfflineModeEvent;
        this.isAiTyping = false;
        this.isOfflineMode = true;
        this.relayState = 'offline';
        if (payload.away_message) {
          this.awayMessage = payload.away_message;
        }
        this.updateHeaderStatus();
        this.renderMessages({ forceScrollBottom: false });
      } catch {
        // Ignore parse error
      }
    });

    this.eventSource.onerror = () => {
      if (Date.now() - this.lastSyncAt >= 10000) {
        this.syncMessages();
      }
    };
  }

  private handleIncomingMessage(msg: ChatMessage): void {
    if (this.messages.some((m) => m.id === msg.id)) return;

    this.messages.push(msg);
    this.renderMessages({ forceScrollBottom: false });

    if (this.options.soundEnabled) {
      playNotificationSound();
    }

    if (!this.isOpen) {
      this.unreadCount += 1;
      this.updateBadge();
    }
  }

  private handleAgentReadReceipt(messageIds: string[]): void {
    let updated = false;
    for (const msg of this.messages) {
      if (messageIds.includes(msg.id)) {
        msg.status = 'read';
        updated = true;
      }
    }
    if (updated) {
      this.renderMessages({ forceScrollBottom: false });
    }
  }

  private async sendMessage(text: string): Promise<void> {
    if (!text || !text.trim() || !this.sessionId) return;

    const cleanText = text.trim();
    const localId = `msg_local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const optimisticMsg: ChatMessage = {
      id: localId,
      sessionId: this.sessionId,
      sender: 'visitor',
      text: cleanText,
      timestamp: Date.now(),
      status: 'queued',
    };

    this.messages.push(optimisticMsg);
    this.renderMessages({ forceScrollBottom: true });

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.sessionToken) {
        headers['X-Session-Token'] = this.sessionToken;
      }

      const res = await fetch(`${this.options.gatewayUrl}/api/v1/client/message`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session_id: this.sessionId,
          session_token: this.sessionToken || undefined,
          local_id: localId,
          text: cleanText,
        }),
      });

      if (res.status === 401) {
        const channelKey = this.options.channelId || 'default';
        localStorage.removeItem(`bsd_chat_session_${channelKey}`);
        localStorage.removeItem(`bsd_chat_token_${channelKey}`);
        this.sessionId = '';
        this.sessionToken = '';
        await this.initSession();

        if (this.sessionId && this.sessionToken) {
          const retryRes = await fetch(`${this.options.gatewayUrl}/api/v1/client/message`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Session-Token': this.sessionToken,
            },
            body: JSON.stringify({
              session_id: this.sessionId,
              session_token: this.sessionToken,
              local_id: localId,
              text: cleanText,
            }),
          });
          if (retryRes.ok) {
            optimisticMsg.status = 'sent';
            this.renderMessages({ forceScrollBottom: false });
            return;
          }
        }
        throw new Error(`HTTP ${res.status}`);
      }

      if (!res.ok) {
        if (res.status === 403) {
          const container = this.shadow?.querySelector('.bsd-chat-container');
          if (container) (container as HTMLElement).style.display = 'none';
        }
        throw new Error(`HTTP ${res.status}`);
      }

      const respData = (await res.json()) as { status?: string };
      optimisticMsg.status = respData.status === 'offline_held' ? 'held' : 'sent';
      if (respData.status === 'offline_held') {
        this.isOfflineMode = true;
        this.relayState = 'offline';
        this.updateHeaderStatus();
      }
      this.renderMessages({ forceScrollBottom: false });
    } catch (err) {
      console.error('[BsdLiveChat] Failed to send message:', err);
      optimisticMsg.status = 'failed';
      this.renderMessages({ forceScrollBottom: false });
    }
  }

  private async submitOfflineContact(name: string, contact: string): Promise<void> {
    if (!name.trim() || !contact.trim()) {
      this.offlineErrorText = this.strings.offlineValidationError;
      this.renderMessages({ forceScrollBottom: false });
      return;
    }

    this.offlineErrorText = '';
    this.offlineSubmitting = true;
    this.renderMessages({ forceScrollBottom: false });

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.sessionToken) {
        headers['X-Session-Token'] = this.sessionToken;
      }

      const res = await fetch(`${this.options.gatewayUrl}/api/v1/client/offline-contact`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session_id: this.sessionId,
          session_token: this.sessionToken || undefined,
          visitor_name: name.trim(),
          visitor_contact: contact.trim(),
        }),
      });

      if (!res.ok) {
        this.offlineErrorText = this.strings.offlineSaveError;
      } else {
        this.offlineSubmitted = true;
      }
    } catch {
      this.offlineErrorText = this.strings.offlineSaveError;
    } finally {
      this.offlineSubmitting = false;
      this.renderMessages({ forceScrollBottom: false });
    }
  }

  private setOpen(open: boolean): void {
    this.isOpen = open;
    const windowEl = this.shadow?.querySelector('.bsd-chat-window');
    const triggerBtn = this.shadow?.querySelector('.bsd-trigger-btn');

    if (this.isOpen) {
      windowEl?.classList.add('open');
      triggerBtn?.classList.add('active');
      this.unreadCount = 0;
      this.updateBadge();
      this.scrollBottom();
      this.syncMessages();
      setTimeout(() => {
        const textarea = this.shadow?.querySelector('.bsd-textarea') as HTMLTextAreaElement | null;
        textarea?.focus();
      }, 200);
    } else {
      windowEl?.classList.remove('open');
      triggerBtn?.classList.remove('active');
    }
  }

  private getMessagesSignature(messages: ChatMessage[]): string {
    return messages.map((m) => `${m.id}:${m.status || ''}:${m.text.length}`).join('|');
  }

  private isNearBottom(list: Element): boolean {
    return list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  }

  private async syncMessages(): Promise<void> {
    if (!this.sessionId || this.isConnecting) return;
    this.lastSyncAt = Date.now();
    try {
      const prevSig = this.getMessagesSignature(this.messages);
      const prevCount = this.messages.length;
      const prevOffline = this.isOfflineMode;
      const prevAway = this.awayMessage;
      const prevAssistant = this.assistantName;
      const prevWelcome = this.options.welcomeMessage;

      const res = await fetch(`${this.options.gatewayUrl}/api/v1/client/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: this.clientId,
          channel_id: this.options.channelId,
          existing_session_id: this.sessionId,
        }),
      });
      if (res.ok) {
        const data: InitSessionResponse = await res.json();
        if (data.session_id) {
          this.sessionId = data.session_id;
          const channelKey = this.options.channelId || 'default';
          localStorage.setItem(`bsd_chat_session_${channelKey}`, this.sessionId);
          if (data.session_token) {
            this.sessionToken = data.session_token;
            localStorage.setItem(`bsd_chat_token_${channelKey}`, this.sessionToken);
          }
        }
        this.applySessionMetadata(data);
        if (data.welcome_message) {
          this.options.welcomeMessage = data.welcome_message;
        }

        let nextMessages = this.messages;
        if (data.history && data.history.length > 0) {
          const serverIds = new Set(data.history.map((m) => m.id));
          const pendingLocal = this.messages.filter(
            (m) => (m.status === 'queued' || m.status === 'failed') && !serverIds.has(m.id)
          );
          nextMessages = [...data.history, ...pendingLocal];
        }

        const nextSig = this.getMessagesSignature(nextMessages);
        const metadataChanged =
          this.isOfflineMode !== prevOffline ||
          this.awayMessage !== prevAway ||
          this.assistantName !== prevAssistant ||
          this.options.welcomeMessage !== prevWelcome;

        if (nextSig !== prevSig || metadataChanged) {
          this.messages = nextMessages;
          this.renderMessages({ forceScrollBottom: false });
          if (!this.isOpen && this.messages.length > prevCount) {
            this.unreadCount += this.messages.length - prevCount;
            this.updateBadge();
          }
        }
      }
    } catch {
      // ignore network errors
    }
  }

  private updateBadge(): void {
    const badgeEl = this.shadow?.querySelector('.bsd-badge') as HTMLElement | null;
    if (!badgeEl) return;

    if (this.unreadCount > 0) {
      badgeEl.style.display = 'flex';
      badgeEl.textContent = this.unreadCount > 9 ? '9+' : String(this.unreadCount);
    } else {
      badgeEl.style.display = 'none';
    }
  }

  private scrollBottom(): void {
    setTimeout(() => {
      const list = this.shadow?.querySelector('.bsd-messages-list');
      if (list) {
        list.scrollTop = list.scrollHeight;
      }
    }, 50);
  }

  private renderSkeleton(): void {
    if (!this.shadow) return;

    const container = document.createElement('div');
    const isLight = this.currentTheme === 'light';
    container.className = `bsd-chat-container ${
      this.options.position === 'bottom-left' ? 'pos-left' : ''
    } ${isLight ? 'theme-light' : ''}`;

    const statusText = this.getHeaderStatusText();
    const themeToggleTitle =
      this.currentTheme === 'dark' ? this.strings.themeToLight : this.strings.themeToDark;

    const themeIconSvg =
      this.currentTheme === 'dark'
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

    container.innerHTML = `
      <div class="bsd-chat-window">
        <div class="bsd-header">
          <div class="bsd-header-left">
            <div class="bsd-avatar-container">
              <div class="bsd-avatar-emblem">
                ${
                  this.options.logoUrl
                    ? `<img src="${this.options.logoUrl}" alt="Bintang Studio LiveChat" class="bsd-avatar-img" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='block';" />
                       <svg class="bsd-avatar-fallback" style="display:none;" viewBox="0 0 24 24"><path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"/></svg>`
                    : `<svg class="bsd-avatar-fallback" viewBox="0 0 24 24"><path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"/></svg>`
                }
              </div>
              <span class="bsd-avatar-online" title="${this.escapeHtml(statusText)}"></span>
            </div>

            <div class="bsd-header-info">
              ${
                !this.options.businessName || this.options.businessName.includes('Bintang Studio')
                  ? `<div class="bsd-brand-title"><span class="bsd-brand-bintang">Bintang</span><span class="bsd-brand-studio">Studio</span> <span class="bsd-brand-support">Support</span></div>`
                  : `<h4>${this.escapeHtml(this.options.businessName)}</h4>`
              }
              <p>${this.escapeHtml(statusText)}</p>
            </div>
          </div>

          <div class="bsd-header-actions">
            <button class="bsd-icon-btn bsd-theme-toggle" title="${this.escapeHtml(themeToggleTitle)}">
              ${themeIconSvg}
            </button>
            <button class="bsd-icon-btn bsd-close-btn" title="${this.escapeHtml(this.strings.closeChat)}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
            </button>
          </div>
        </div>

        <div class="bsd-messages-list">
          <div class="bsd-welcome-card">
            <div class="bsd-welcome-header">
              <svg viewBox="0 0 24 24"><path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"/></svg>
              <span>${this.escapeHtml(this.strings.welcomeHeader)}</span>
            </div>
            <div class="bsd-welcome-body">${this.escapeHtml(this.options.welcomeMessage)}</div>
          </div>
        </div>

        <div class="bsd-input-wrap">
          <textarea class="bsd-textarea" placeholder="${this.escapeHtml(this.strings.placeholder)}" rows="1"></textarea>
          <button class="bsd-send-btn" title="${this.escapeHtml(this.strings.send)}">
            <svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
          </button>
        </div>
        <div class="bsd-powered">
          Powered by <a href="https://bintangstudio.tech" target="_blank" rel="noopener"><span class="bsd-brand-bintang">Bintang</span><span class="bsd-brand-studio">Studio</span></a>
        </div>
      </div>

      <button class="bsd-trigger-btn" title="${this.escapeHtml(this.strings.triggerTitle)}">
        <div class="bsd-trigger-icon-chat">
          ${
            this.options.logoUrl
              ? `<img src="${this.options.logoUrl}" alt="LiveChat" class="bsd-trigger-img" onerror="this.style.display='none'; if (this.nextElementSibling) (this.nextElementSibling as HTMLElement).style.display='block';" />
                 <svg class="bsd-trigger-svg-fallback" style="display:none;" viewBox="0 0 24 24"><path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"/></svg>`
              : `<svg class="bsd-trigger-svg-fallback" viewBox="0 0 24 24"><path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"/></svg>`
          }
        </div>
        <div class="bsd-trigger-icon-close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </div>
        <div class="bsd-trigger-wa-badge" title="WhatsApp Bridge">
          <svg viewBox="0 0 24 24"><path d="M17.472 14.382c-.301-.15-1.78-.879-2.056-.98-.276-.1-.477-.15-.678.15-.2.302-.779.98-.955 1.18-.175.201-.351.226-.652.075-.302-.151-1.272-.47-2.423-1.498-.897-.8-1.503-1.789-1.68-2.09-.175-.302-.019-.465.132-.615.136-.135.301-.351.451-.527.151-.176.201-.293.302-.49.1-.197.05-.37-.025-.521-.075-.151-.678-1.634-.929-2.238-.244-.589-.493-.509-.678-.518-.175-.009-.376-.011-.577-.011-.201 0-.527.075-.803.376-.276.301-1.054 1.03-1.054 2.512 0 1.482 1.079 2.912 1.23 3.113.15.201 2.124 3.243 5.145 4.548.718.311 1.279.497 1.716.636.721.23 1.377.197 1.896.12.577-.087 1.78-.727 2.031-1.429.251-.702.251-1.303.176-1.429-.076-.125-.276-.201-.577-.352z"/></svg>
        </div>
        <span class="bsd-badge" style="display: none;">0</span>
      </button>
    `;

    this.shadow.appendChild(container);

    const triggerBtn = container.querySelector('.bsd-trigger-btn') as HTMLElement;
    const closeBtn = container.querySelector('.bsd-close-btn') as HTMLElement;
    const themeBtn = container.querySelector('.bsd-theme-toggle') as HTMLElement;
    const textarea = container.querySelector('.bsd-textarea') as HTMLTextAreaElement;
    const sendBtn = container.querySelector('.bsd-send-btn') as HTMLElement;

    triggerBtn.addEventListener('click', () => this.setOpen(!this.isOpen));
    closeBtn.addEventListener('click', () => this.setOpen(false));
    themeBtn.addEventListener('click', () => this.toggleTheme());

    const handleSend = () => {
      const val = textarea.value.trim();
      if (!val) return;
      this.sendMessage(val);
      textarea.value = '';
      textarea.style.height = '44px';
    };

    sendBtn.addEventListener('click', handleSend);

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    });

    textarea.addEventListener('input', () => {
      textarea.style.height = '44px';
      textarea.style.height = `${Math.min(textarea.scrollHeight, 100)}px`;
    });
  }

  private buildCheckHtml(msg: ChatMessage): string {
    if (msg.sender !== 'visitor') return '';
    if (msg.status === 'read') {
      return `
        <svg class="bsd-check-icon read" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="M1 12l4 4L15 4M7 12l4 4L21 4"/>
        </svg>
      `;
    }
    if (msg.status === 'sent' || msg.status === 'delivered') {
      return `
        <svg class="bsd-check-icon sent" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M20 6L9 17l-5-5"/>
        </svg>
      `;
    }
    return '';
  }

  private createMessageBubble(msg: ChatMessage, animate: boolean = false): HTMLElement {
    const bubble = document.createElement('div');
    bubble.className = animate
      ? `bsd-bubble ${msg.sender} bsd-bubble-enter`
      : `bsd-bubble ${msg.sender}`;
    bubble.dataset.msgId = msg.id;
    bubble.dataset.status = msg.status || '';

    const timeStr = new Date(msg.timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });

    const aiLabel = this.assistantName || this.strings.assistantDefaultName;
    const aiLabelHtml =
      msg.sender === 'ai' ? `<div class="bsd-ai-badge">${this.escapeHtml(aiLabel)}</div>` : '';

    bubble.innerHTML = `
      ${aiLabelHtml}
      <div class="bsd-bubble-text">${this.escapeHtml(msg.text)}</div>
      <div class="bsd-meta-row">
        <span>${timeStr}</span>
        ${this.buildCheckHtml(msg)}
      </div>
    `;
    return bubble;
  }

  private renderMessages(options?: { forceScrollBottom?: boolean }): void {
    const list = this.shadow?.querySelector('.bsd-messages-list') as HTMLElement | null;
    if (!list) return;

    const wasNearBottom = this.isNearBottom(list);
    let hasNewContent = false;

    // 1. Ensure welcome card exists & update only if welcome text changed
    let welcomeCard = list.querySelector('.bsd-welcome-card') as HTMLElement | null;
    if (!welcomeCard) {
      welcomeCard = document.createElement('div');
      welcomeCard.className = 'bsd-welcome-card';
      welcomeCard.innerHTML = `
        <div class="bsd-welcome-header">
          <svg viewBox="0 0 24 24"><path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"/></svg>
          <span>${this.escapeHtml(this.strings.welcomeHeader)}</span>
        </div>
        <div class="bsd-welcome-body">${this.escapeHtml(this.options.welcomeMessage)}</div>
      `;
      list.prepend(welcomeCard);
    } else {
      const bodyEl = welcomeCard.querySelector('.bsd-welcome-body') as HTMLElement | null;
      const escapedWelcome = this.escapeHtml(this.options.welcomeMessage);
      if (bodyEl && bodyEl.innerHTML !== escapedWelcome) {
        bodyEl.innerHTML = escapedWelcome;
      }
    }

    // 2. Keyed reconciliation for message bubbles (never recreate unchanged nodes)
    const existingMap = new Map<string, HTMLElement>();
    list.querySelectorAll('.bsd-bubble[data-msg-id]').forEach((node) => {
      const el = node as HTMLElement;
      const id = el.dataset.msgId;
      if (id) existingMap.set(id, el);
    });

    const targetIds = new Set(this.messages.map((m) => m.id));
    for (const [id, el] of existingMap) {
      if (!targetIds.has(id)) {
        el.remove();
        existingMap.delete(id);
      }
    }

    const typingNode = list.querySelector('.bsd-typing-bubble') as HTMLElement | null;
    const offlineNode = list.querySelector('.bsd-offline-card') as HTMLElement | null;
    const footerAnchor = typingNode || offlineNode;
    const aiLabel = this.assistantName || this.strings.assistantDefaultName;

    for (const msg of this.messages) {
      const existing = existingMap.get(msg.id);
      if (existing) {
        const nextStatus = msg.status || '';
        if (existing.dataset.status !== nextStatus) {
          existing.dataset.status = nextStatus;
          const metaRow = existing.querySelector('.bsd-meta-row');
          if (metaRow) {
            const oldIcon = metaRow.querySelector('.bsd-check-icon');
            if (oldIcon) oldIcon.remove();
            const checkHtml = this.buildCheckHtml(msg);
            if (checkHtml) {
              metaRow.insertAdjacentHTML('beforeend', checkHtml);
            }
          }
        }
        if (msg.sender === 'ai') {
          const badgeEl = existing.querySelector('.bsd-ai-badge');
          if (badgeEl && badgeEl.textContent !== aiLabel) {
            badgeEl.textContent = aiLabel;
          }
        }
      } else {
        const bubble = this.createMessageBubble(msg, this.hasInitialRender);
        if (footerAnchor && footerAnchor.parentElement === list) {
          list.insertBefore(bubble, footerAnchor);
        } else {
          list.appendChild(bubble);
        }
        hasNewContent = true;
      }
    }

    // 3. Reconcile AI typing indicator without touching existing bubbles
    const currentTyping = list.querySelector('.bsd-typing-bubble') as HTMLElement | null;
    if (this.isAiTyping) {
      const typingText = `${aiLabel} ${this.strings.typingSuffix}`;
      if (!currentTyping) {
        const typingEl = document.createElement('div');
        typingEl.className = 'bsd-typing-bubble';
        typingEl.innerHTML = `
          <div class="bsd-typing-dots"><span></span><span></span><span></span></div>
          <span class="bsd-typing-text">${this.escapeHtml(typingText)}</span>
        `;
        const currentOffline = list.querySelector('.bsd-offline-card');
        if (currentOffline && currentOffline.parentElement === list) {
          list.insertBefore(typingEl, currentOffline);
        } else {
          list.appendChild(typingEl);
        }
        hasNewContent = true;
      } else {
        const txtEl = currentTyping.querySelector('.bsd-typing-text');
        if (txtEl && txtEl.textContent !== typingText) {
          txtEl.textContent = typingText;
        }
      }
    } else if (currentTyping) {
      currentTyping.remove();
    }

    // 4. Reconcile Mode Offline card without wiping user form input unless state changes
    let currentOffline = list.querySelector('.bsd-offline-card') as HTMLElement | null;
    if (this.isOfflineMode) {
      const stateKey = `${this.offlineSubmitted ? '1' : '0'}|${this.offlineSubmitting ? '1' : '0'}|${this.offlineErrorText}|${this.awayMessage}`;
      if (!currentOffline || currentOffline.dataset.offlineState !== stateKey) {
        if (!currentOffline) {
          currentOffline = document.createElement('div');
          currentOffline.className = 'bsd-offline-card';
          list.appendChild(currentOffline);
          hasNewContent = true;
        }
        currentOffline.dataset.offlineState = stateKey;

        if (this.offlineSubmitted) {
          currentOffline.innerHTML = `
            <div>${this.escapeHtml(this.awayMessage || this.strings.defaultAway)}</div>
            <div class="bsd-offline-success">${this.escapeHtml(this.strings.offlineSuccessText)}</div>
          `;
        } else {
          currentOffline.innerHTML = `
            <div>${this.escapeHtml(this.awayMessage || this.strings.defaultAway)}</div>
            <div style="font-weight:600;">${this.escapeHtml(this.strings.offlineFormTitle)}</div>
            <form class="bsd-offline-form" novalidate>
              <label class="bsd-offline-label">${this.escapeHtml(this.strings.offlineNameLabel)}</label>
              <input type="text" class="bsd-offline-input bsd-offline-name" placeholder="${this.escapeHtml(this.strings.offlineNamePlaceholder)}" />
              <label class="bsd-offline-label">${this.escapeHtml(this.strings.offlineContactLabel)}</label>
              <input type="text" class="bsd-offline-input bsd-offline-contact" placeholder="${this.escapeHtml(this.strings.offlineContactPlaceholder)}" />
              ${
                this.offlineErrorText
                  ? `<div class="bsd-offline-error">${this.escapeHtml(this.offlineErrorText)}</div>`
                  : ''
              }
              <button type="submit" class="bsd-offline-submit" ${this.offlineSubmitting ? 'disabled' : ''}>
                ${this.escapeHtml(
                  this.offlineSubmitting ? this.strings.offlineSubmittingBtn : this.strings.offlineSubmitBtn
                )}
              </button>
            </form>
          `;

          const formEl = currentOffline.querySelector('.bsd-offline-form') as HTMLFormElement | null;
          if (formEl) {
            formEl.addEventListener('submit', (e) => {
              e.preventDefault();
              const nameInput = formEl.querySelector('.bsd-offline-name') as HTMLInputElement | null;
              const contactInput = formEl.querySelector('.bsd-offline-contact') as HTMLInputElement | null;
              this.submitOfflineContact(nameInput?.value || '', contactInput?.value || '');
            });
          }
        }
      }
    } else if (currentOffline) {
      currentOffline.remove();
    }

    // 5. Only scroll when explicitly requested or when already near bottom and new content arrived
    if (options?.forceScrollBottom || (hasNewContent && wasNearBottom)) {
      this.scrollBottom();
    }
    this.hasInitialRender = true;
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML.replace(/\n/g, '<br>');
  }
}
