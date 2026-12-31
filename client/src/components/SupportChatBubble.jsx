import React, { useEffect, useRef, useState } from 'react';
import { MessageCircle, Send, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { useToast } from '../context/ToastContext.jsx';

export default function SupportChatBubble({ chat, isRemote, onRefresh }) {
  const { showToast } = useToast();
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef(null);

  const open = Boolean(chat?.open) && !isRemote;
  const messages = Array.isArray(chat?.messages) ? chat.messages : [];
  const unread = Number(chat?.unreadCount) || 0;

  useEffect(() => {
    if (!open) {
      setExpanded(false);
      return;
    }
    if (expanded && unread > 0) {
      apiFetch('/api/remote/chat/read', { method: 'POST' })
        .then(() => onRefresh?.())
        .catch(() => {});
    }
  }, [open, expanded, unread, onRefresh]);

  useEffect(() => {
    if (expanded && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [expanded, messages.length]);

  if (!open) return null;

  async function handleSend(e) {
    e.preventDefault();
    const clean = text.trim();
    if (!clean || sending) return;
    setSending(true);
    try {
      await apiFetch('/api/remote/chat/send', {
        method: 'POST',
        body: { text: clean }
      });
      setText('');
      await onRefresh?.();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed bottom-4 left-4 z-40">
      {expanded ? (
        <div className="w-80 max-w-[90vw] bg-white border border-[#E4DDD3] rounded-2xl shadow-xl overflow-hidden flex flex-col">
          <div className="px-3.5 py-2.5 bg-[#292524] text-white flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <span className="w-2 h-2 rounded-full bg-[#4ADE80]" />
              <span>{chat?.adminName || 'Soporte Técnico'}</span>
            </div>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              title="Minimizar chat"
              aria-label="Minimizar chat"
              className="p-1 rounded-lg hover:bg-white/15 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div ref={listRef} className="max-h-64 min-h-[140px] overflow-y-auto p-3 bg-[#FAF8F5] space-y-2 text-xs">
            {messages.length === 0 ? (
              <div className="text-center text-[#78716C] py-8">
                Soporte técnico está disponible para ayudarte.
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex ${m.sender === 'client' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[82%] px-3 py-1.5 rounded-xl leading-snug ${
                      m.sender === 'client'
                        ? 'bg-[#D95D39] text-white'
                        : 'bg-white border border-[#E4DDD3] text-[#1C1917]'
                    }`}
                  >
                    <div className="break-words">{m.text}</div>
                    <div className={`text-[10px] mt-0.5 ${m.sender === 'client' ? 'text-white/75' : 'text-[#A8A29E]'}`}>
                      {m.ts ? new Date(m.ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : ''}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleSend} className="p-2 bg-white border-t border-[#EFEAE2] flex items-center gap-1.5">
            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Escribí tu respuesta..."
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] text-xs focus:outline-none focus:border-[#D95D39]"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              aria-label="Enviar mensaje"
              className="p-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white disabled:opacity-45 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          title="Mensaje de Soporte Técnico"
          aria-label="Abrir chat de soporte"
          className="relative w-11 h-11 rounded-full bg-[#292524] hover:bg-[#1C1917] text-white shadow-lg flex items-center justify-center cursor-pointer transition hover:scale-105"
        >
          <MessageCircle className="w-5 h-5" />
          {unread > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#D95D39] text-white text-[10px] font-bold flex items-center justify-center tabular-nums border-2 border-[#F5F2EC]">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
      )}
    </div>
  );
}
